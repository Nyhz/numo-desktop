//! Datos de mercado: peticiones HTTPS a una lista cerrada de servidores, con
//! la clave del usuario donde el servidor la pide.

use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

use md5::{Digest, Md5};
use rusqlite::Connection;
use tauri::State;

use crate::{backup::civil_from_days, err, CmdResult, Db};

/// Únicos servidores a los que la app puede conectarse.
pub(crate) const ALLOWED_HOSTS: &[&str] = &[
    "query1.finance.yahoo.com",
    "query2.finance.yahoo.com",
    "data-api.ecb.europa.eu",
    "markets.ft.com",
    BOERSE_API,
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

/// Lo más que se espera a un servidor. Uno que no responde en este tiempo no lo va
/// a hacer al reintentar (suele ser un cortafuegos que deja la petición colgada).
const CONNECT_TIMEOUT: Duration = Duration::from_secs(8);
const TIMEOUT: Duration = Duration::from_secs(20);

pub(crate) fn check_url(url: &str) -> Result<reqwest::Url, String> {
    let parsed = reqwest::Url::parse(url).map_err(err)?;
    let host = parsed.host_str().unwrap_or_default();
    if parsed.scheme() != "https" || !ALLOWED_HOSTS.contains(&host) {
        return Err(format!("Destino no permitido: {host}"));
    }
    Ok(parsed)
}

/// Hueco mínimo entre dos peticiones al mismo servidor, que bloquean las ráfagas
/// (Yahoo responde 429). Cada servidor lleva su turno: pedir a uno no hace esperar a otro.
pub(crate) const REQUEST_GAP: Duration = Duration::from_millis(350);

static NEXT_SLOT: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);

/// Reserva el siguiente hueco libre del servidor y devuelve cuánto hay que esperar
/// hasta él. La espera se hace aquí, en nativo: los temporizadores de la interfaz se
/// congelan cuando la ventana no está a la vista.
pub(crate) fn reserve_slot(host: &str) -> Duration {
    // Los dos servidores de Yahoo son el mismo servicio y cuentan como uno.
    let key = if host.ends_with(".finance.yahoo.com") { "yahoo" } else { host };
    let now = Instant::now();
    let mut guard = NEXT_SLOT.lock().unwrap_or_else(|e| e.into_inner());
    let next = guard.get_or_insert_with(HashMap::new);
    let slot = match next.get(key) {
        Some(&t) if t > now => t,
        _ => now,
    };
    next.insert(key.to_owned(), slot + REQUEST_GAP);
    slot - now
}

// ── Deutsche Börse ─────────────────────────────────────────────────────────
// Su API pide que cada petición vaya firmada como la firma su web: sin firma, o con
// una que no vale, el histórico llega vacío («{}», con un 200). La firma usa una sal
// que viene en el JavaScript de su web; si la cambian, se vuelve a leer de allí.

pub(crate) const BOERSE_API: &str = "api.live.deutsche-boerse.com";
const BOERSE_SITE: &str = "https://live.deutsche-boerse.com/";
const BOERSE_SALT: &str = "af5a8d16eb5dc49f8a72b26fd9185475c7a";
static LEARNED_SALT: Mutex<Option<String>> = Mutex::new(None);
/// Cuándo se leyó la sal de la web por última vez: como mucho una vez por hora.
static SALT_CHECKED: Mutex<Option<Instant>> = Mutex::new(None);
const SALT_RECHECK: Duration = Duration::from_secs(3600);

fn md5_hex(s: &str) -> String {
    Md5::digest(s.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// Cabeceras con las que la web de Deutsche Börse firma una petición a `url`.
pub(crate) fn boerse_headers(url: &str, salt: &str, unix_secs: i64) -> [(&'static str, String); 3] {
    let (y, mo, d) = civil_from_days(unix_secs.div_euclid(86_400));
    let s = unix_secs.rem_euclid(86_400);
    let (h, mi, se) = (s / 3600, s % 3600 / 60, s % 60);
    let date = format!("{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{se:02}Z");
    let trace = md5_hex(&format!("{date}{url}{salt}"));
    [("Client-Date", date), ("X-Client-TraceId", trace), ("X-Security", md5_hex(&format!("{y:04}{mo:02}{d:02}{h:02}{mi:02}")))]
}

/// El script principal de la web (`main.<huella>.js`), tal como lo enlaza su página.
pub(crate) fn boerse_main_script(html: &str) -> Option<&str> {
    let start = html.find("src=\"main.")? + 5;
    let name = &html[start..start + html[start..].find('"')?];
    (name.ends_with(".js") && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')).then_some(name)
}

/// La sal de la firma dentro de ese script: `tracing:{salt:"…"}`.
pub(crate) fn boerse_salt_in(js: &str) -> Option<&str> {
    let start = js.find("tracing:{salt:\"")? + 15;
    let salt = &js[start..start + js[start..].find('"')?];
    (!salt.is_empty() && salt.len() <= 128 && salt.chars().all(|c| c.is_ascii_alphanumeric())).then_some(salt)
}

fn boerse_salt() -> String {
    LEARNED_SALT.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_else(|| BOERSE_SALT.to_owned())
}

/// Vuelve a leer la sal de la web de Deutsche Börse (si no se ha hecho hace poco).
/// Devuelve si ha cambiado.
async fn refresh_boerse_salt(client: &reqwest::Client) -> Result<bool, String> {
    {
        let mut checked = SALT_CHECKED.lock().unwrap_or_else(|e| e.into_inner());
        if checked.is_some_and(|t| t.elapsed() < SALT_RECHECK) {
            return Ok(false);
        }
        *checked = Some(Instant::now());
    }
    let get = |url: String| async move { client.get(url).send().await.and_then(|r| r.error_for_status()).map_err(err)?.text().await.map_err(err) };
    let html = get(BOERSE_SITE.to_owned()).await?;
    let script = boerse_main_script(&html).ok_or("Deutsche Börse: no se encuentra el script de su web")?;
    let js = get(format!("{BOERSE_SITE}{script}")).await?;
    let salt = boerse_salt_in(&js).ok_or("Deutsche Börse: ha cambiado la firma de su web")?.to_owned();
    let changed = salt != boerse_salt();
    *LEARNED_SALT.lock().unwrap_or_else(|e| e.into_inner()) = Some(salt);
    Ok(changed)
}

fn unix_now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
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

/// Un solo cliente para toda la app: reutiliza las conexiones abiertas (y, con
/// HTTP/2, varias peticiones van por la misma), así no se negocia TLS cada vez.
fn client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    if let Some(c) = CLIENT.get() {
        return Ok(c);
    }
    let built = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(TIMEOUT)
        // Las redirecciones solo se siguen dentro del mismo servidor: la clave de Indexa
        // va en una cabecera propia que reqwest no quita al saltar a otro.
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            let origin = attempt.previous().first().and_then(|u| u.host_str()).map(str::to_owned);
            let same = attempt.url().scheme() == "https" && attempt.url().host_str().map(str::to_owned) == origin;
            let many = attempt.previous().len() >= 5;
            if !same {
                attempt.error("redirección a otro servidor")
            } else if many {
                attempt.error("demasiadas redirecciones")
            } else {
                attempt.follow()
            }
        }))
        .build()
        .map_err(err)?;
    Ok(CLIENT.get_or_init(|| built))
}

/// Una petición, con un reintento si falla la conexión o el servidor (5xx).
async fn fetch(client: &reqwest::Client, url: &reqwest::Url, auth: Option<&(&'static str, String)>, debug: bool) -> Result<String, String> {
    let host = url.host_str().unwrap_or_default();
    // Un fallo de conexión o del servidor (5xx) se reintenta una vez, al segundo y medio:
    // suelen ser pasajeros. Un 4xx o un servidor que no contesta, no: no va a cambiar.
    let mut last = String::new();
    for attempt in 0..2 {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_millis(1500)).await;
            if debug {
                eprintln!("[numo]   reintento: {last}");
            }
        }
        let mut request = client.get(url.clone()).header("Accept", "*/*");
        if let Some((name, value)) = auth {
            request = request.header(*name, value);
        }
        match host {
            // El cortafuegos de Nasdaq corta (o deja colgada) cualquier petición que no
            // parezca de un navegador: hace falta HTTP/2 y estas cabeceras.
            "api.nasdaq.com" => {
                request = request
                    .header("Accept-Language", "en-US,en;q=0.9")
                    .header("sec-fetch-mode", "cors")
                    .header("sec-fetch-site", "same-site")
                    .header("sec-fetch-dest", "empty");
            }
            // El histórico de FT solo responde a peticiones marcadas como AJAX.
            "markets.ft.com" if url.path().contains("/ajax/") => {
                request = request.header("X-Requested-With", "XMLHttpRequest");
            }
            BOERSE_API => {
                for (name, value) in boerse_headers(url.as_str(), &boerse_salt(), unix_now()) {
                    request = request.header(name, value);
                }
            }
            _ => {}
        }
        let res = match request.send().await {
            Ok(r) => r,
            Err(e) if e.is_timeout() => return Err(format!("Sin respuesta en {} s", TIMEOUT.as_secs())),
            Err(e) => {
                last = format!("Sin conexión: {}", e.without_url());
                continue;
            }
        };
        let status = res.status();
        if debug {
            eprintln!("[numo]   -> {} {:?}", status.as_u16(), res.version());
        }
        if status.is_server_error() {
            last = format!("HTTP {}", status.as_u16());
            continue;
        }
        if !status.is_success() {
            return Err(format!("HTTP {}", status.as_u16()));
        }
        return res.text().await.map_err(|e| if e.is_timeout() { format!("Sin respuesta en {} s", TIMEOUT.as_secs()) } else { err(e) });
    }
    Err(last)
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
    // Las webs de precios bloquean las ráfagas (Yahoo responde 429): las peticiones a
    // un mismo servidor se espacian. El BCE, Binance e Indexa son APIs públicas y no lo necesitan.
    if !matches!(host.as_str(), "data-api.ecb.europa.eu" | "data-api.binance.vision" | "api.indexacapital.com") {
        tokio::time::sleep(reserve_slot(&host)).await;
    }
    let debug = std::env::var_os("NUMO_DEBUG").is_some();
    if debug {
        eprintln!("[numo] GET {shown}");
    }
    let client = client()?;
    let result = fetch(client, &parsed, auth.as_ref(), debug).await;
    // Deutsche Börse no acepta la firma: puede que haya cambiado la sal de su web.
    if host == BOERSE_API && matches!(&result, Ok(body) if body.trim() == "{}") && refresh_boerse_salt(client).await.unwrap_or(false) {
        if debug {
            eprintln!("[numo]   Deutsche Börse: sal nueva, se repite");
        }
        return fetch(client, &parsed, auth.as_ref(), debug).await;
    }
    result
}
