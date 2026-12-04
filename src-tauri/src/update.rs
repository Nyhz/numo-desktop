//! Versiones nuevas de la app: buscarlas, instalarlas y la página de descargas.

use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::UpdaterExt;
use tauri_plugin_window_state::AppHandleExt;

use crate::{err, CmdResult, WINDOW_STATE};

/// Página de versiones del repositorio: de ahí se descargan los instaladores.
pub(crate) const RELEASES_URL: &str = "https://github.com/Nyhz/numo-desktop/releases/latest";

/// Abre la página de descargas en el navegador. La dirección es fija: la
/// interfaz no puede abrir ninguna otra.
#[tauri::command]
pub(crate) fn open_releases(app: AppHandle) -> CmdResult<()> {
    app.opener().open_url(RELEASES_URL, None::<&str>).map_err(err)
}

// ── Actualización de la app ─────────────────────────────────────────────────
// Las versiones se publican en GitHub con un `latest.json` firmado (lo genera el
// flujo de publicación). La app lo consulta, descarga el instalador, comprueba
// la firma con la clave pública de tauri.conf.json y se reinicia ya actualizada.

#[derive(Serialize)]
pub(crate) struct UpdateInfo {
    version: String,
    notes: String,
}

/// Mira si hay publicada una versión más nueva. No descarga nada.
#[tauri::command]
pub(crate) async fn check_update(app: AppHandle) -> CmdResult<Option<UpdateInfo>> {
    let update = app
        .updater()
        .map_err(err)?
        .check()
        .await
        .map_err(|e| format!("No se pudo consultar la última versión: {e}"))?;
    Ok(update.map(|u| UpdateInfo {
        version: u.version.clone(),
        notes: u.body.clone().unwrap_or_default(),
    }))
}

/// Descarga la versión nueva, la instala y reinicia la app. `on_progress` recibe
/// el porcentaje descargado.
#[tauri::command]
pub(crate) async fn install_update(app: AppHandle, on_progress: tauri::ipc::Channel<u8>) -> CmdResult<()> {
    let update = app
        .updater()
        .map_err(err)?
        .check()
        .await
        .map_err(|e| format!("No se pudo consultar la última versión: {e}"))?
        .ok_or("Ya tienes la última versión")?;
    let mut got: u64 = 0;
    let mut last: u8 = 0;
    update
        .download_and_install(
            |chunk, total| {
                got += chunk as u64;
                let pct = total.map_or(0, |t| (got.saturating_mul(100) / t.max(1)).min(100) as u8);
                if pct != last {
                    last = pct;
                    let _ = on_progress.send(pct);
                }
            },
            || {},
        )
        .await
        .map_err(|e| format!("No se pudo instalar la versión nueva: {e}"))?;
    // Reiniciar no pasa por el cierre normal: se guarda aquí para volver a la misma ventana.
    let _ = app.save_window_state(WINDOW_STATE);
    app.restart();
}
