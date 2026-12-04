//! Datos de mercado: peticiones HTTPS a una lista cerrada de servidores, con
//! la clave del usuario donde el servidor la pide.

use std::{sync::Mutex, time::Duration};

use rusqlite::Connection;
use tauri::State;

use crate::{err, CmdResult, Db};

/// Únicos servidores a los que la app puede conectarse.
pub(crate) const ALLOWED_HOSTS: &[&str] = &[
    "query1.finance.yahoo.com",
    "query2.finance.yahoo.com",
    "data-api.ecb.europa.eu",
    "markets.ft.com",
    "api.boerse-frankfurt.de",
    "apiweb.bolsasymercados.es",
    "api.nasdaq.com",
    "www.fundinfo.com",
    "data-api.binance.vision",
    "api.indexacapital.com",
];

/// Servidores que piden una clave del usuario. La clave vive en la tabla `meta`
/// con el prefijo `secret:`; la añade este núcleo a cada petición y la interfaz
/// no la carga al arrancar (solo sabe si existe).
pub(crate) const SECRET_PREFIX: &str = "secret:";

pub(crate) const USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15";

pub(crate) fn check_url(url: &str) -> Result<reqwest::Url, String> {
    let parsed = reqwest::Url::parse(url).map_err(err)?;
    let host = parsed.host_str().unwrap_or_default();
    if parsed.scheme() != "https" || !ALLOWED_HOSTS.contains(&host) {
        return Err(format!("Destino no permitido: {host}"));
    }
    Ok(parsed)
}

/// Hueco mínimo entre peticiones a Yahoo, que bloquea las ráfagas (HTTP 429).
pub(crate) const YAHOO_GAP: Duration = Duration::from_millis(350);

pub(crate) static NEXT_YAHOO_SLOT: Mutex<Option<std::time::Instant>> = Mutex::new(None);

/// Reserva el siguiente hueco libre y devuelve cuánto hay que esperar hasta él.
/// La espera se hace aquí, en nativo: los temporizadores de la interfaz se
/// congelan cuando la ventana no está a la vista.
pub(crate) fn reserve_yahoo_slot() -> Duration {
    let now = std::time::Instant::now();
    let mut next = NEXT_YAHOO_SLOT.lock().unwrap_or_else(|e| e.into_inner());
    let slot = match *next {
        Some(t) if t > now => t,
        _ => now,
    };
    *next = Some(slot + YAHOO_GAP);
    slot - now
}

/// Clave guardada para un servicio (`indexa`), o un error que dice dónde ponerla.
pub(crate) fn secret(conn: &Connection, name: &str, label: &str) -> Result<String, String> {
    let found: Option<String> = conn
        .query_row(
            "SELECT value FROM meta WHERE key = ?1",
            [format!("{SECRET_PREFIX}{name}")],
            |r| r.get(0),
        )
        .ok();
    match found {
        Some(v) if !v.trim().is_empty() => Ok(v.trim().to_owned()),
        _ => Err(format!("Falta la clave de {label}: ponla en Ajustes → Conexiones")),
    }
}

/// Añade a la petición la clave que pide su servidor, si pide alguna.
pub(crate) fn authorize(conn: &Connection, url: reqwest::Url) -> Result<(reqwest::Url, Option<(&'static str, String)>), String> {
    match url.host_str().unwrap_or_default() {
        "api.indexacapital.com" => {
            let token = secret(conn, "indexa", "Indexa Capital")?;
            Ok((url, Some(("X-AUTH-TOKEN", token))))
        }
        _ => Ok((url, None)),
    }
}

/// GET por HTTPS limitado a los servidores de datos de mercado.
#[tauri::command]
pub(crate) async fn http_get(db: State<'_, Db>, url: String) -> CmdResult<String> {
    let parsed = check_url(&url)?;
    let host = parsed.host_str().unwrap_or_default().to_owned();
    let shown = format!("{host}{}", parsed.path());
    // La clave se lee antes de cualquier espera para no retener la base de datos.
    let (parsed, auth) = {
        let conn = db.conn.lock().map_err(err)?;
        authorize(&conn, parsed)?
    };
    // Las webs de precios bloquean las ráfagas (Yahoo responde 429): las peticiones
    // se espacian. El BCE, Binance e Indexa son APIs públicas y no lo necesitan.
    if !matches!(host.as_str(), "data-api.ecb.europa.eu" | "data-api.binance.vision" | "api.indexacapital.com") {
        tokio::time::sleep(reserve_yahoo_slot()).await;
    }
    let debug = std::env::var_os("NUMO_DEBUG").is_some();
    if debug {
        eprintln!("[numo] GET {shown}");
    }
    // Las redirecciones solo se siguen dentro del mismo servidor: la clave de Indexa
    // va en una cabecera propia que reqwest no quita al saltar a otro.
    let origin = host.clone();
    let client = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(Duration::from_secs(25))
        .redirect(reqwest::redirect::Policy::custom(move |attempt| {
            let same = attempt.url().scheme() == "https" && attempt.url().host_str() == Some(origin.as_str());
            if !same {
                attempt.error("redirección a otro servidor")
            } else if attempt.previous().len() >= 5 {
                attempt.error("demasiadas redirecciones")
            } else {
                attempt.follow()
            }
        }))
        .build()
        .map_err(err)?;
    let mut request = client.get(parsed).header("Accept", "*/*");
    if let Some((name, value)) = auth {
        request = request.header(name, value);
    }
    if host == "markets.ft.com" && url.contains("/ajax/") {
        // El histórico de FT solo responde a peticiones marcadas como AJAX.
        request = request.header("X-Requested-With", "XMLHttpRequest");
    }
    // Un fallo de conexión o del servidor (5xx) se reintenta una vez, al segundo y medio:
    // suelen ser pasajeros. Un 4xx no: la respuesta no va a cambiar.
    let mut last = String::new();
    for attempt in 0..2 {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_millis(1500)).await;
            if debug {
                eprintln!("[numo]   reintento: {last}");
            }
        }
        let Some(req) = request.try_clone() else { break };
        let res = match req.send().await {
            Ok(r) => r,
            Err(e) => {
                last = format!("Sin conexión: {}", e.without_url());
                continue;
            }
        };
        let status = res.status();
        if debug {
            eprintln!("[numo]   -> {}", status.as_u16());
        }
        if status.is_server_error() {
            last = format!("HTTP {}", status.as_u16());
            continue;
        }
        if !status.is_success() {
            return Err(format!("HTTP {}", status.as_u16()));
        }
        return res.text().await.map_err(err);
    }
    Err(last)
}
