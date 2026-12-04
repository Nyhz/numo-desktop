# Desarrollo de Numo

Notas para quien trabaja en el código. Lo que hace la app y cómo se usa está en el [README](../README.md); dónde están los datos y en qué formato, en [datos.md](datos.md); y por qué está hecha así, en [decisiones.md](decisiones.md).

## Poner en marcha

```
pnpm install
pnpm dev            # abre la app en modo desarrollo
pnpm build          # genera Numo App.app en src-tauri/target/release/bundle/macos/
pnpm test           # tests del motor de cálculo y de los lectores de datos de mercado
pnpm test:native    # tests del núcleo nativo (Rust)
pnpm test:ui        # recorre todas las pantallas en un navegador (bajo demanda; ver «Pruebas de pantallas»)
pnpm typecheck
pnpm dev:web        # solo la interfaz en un navegador, con la cartera de ejemplo
```

Requisitos para compilar en local: Node 22+, pnpm, Rust y, en macOS, las herramientas de línea de comandos de Xcode.

Cada cambio que se sube a `main` pasa las comprobaciones de `.github/workflows/ci.yml` (tipos, tests del motor y tests del núcleo nativo).

En `pnpm dev:web`: `?splash=full` enseña la animación de arranque completa (el logo que se llena) con la cartera de ejemplo, `?splash=off` la quita y `?update=1.2.3` simula que hay una versión nueva.

## Cómo está hecha

Una idea manda sobre todo lo demás: **solo se guarda lo que tú registras** (cuentas, activos, operaciones, bloques del plan, inmuebles e hipotecas) y los datos de mercado descargados. Posiciones, lotes, plusvalías, rentabilidades, cuadros de amortización e informes se calculan al vuelo cada vez; no hay tablas derivadas que puedan desincronizarse.

| Carpeta | Qué hay |
|---|---|
| `shared/` | Modelo de datos, validación y el **motor de cálculo** (funciones puras, con tests): libro de operaciones y lotes FIFO, serie diaria y rentabilidad, informe anual, plan, hipoteca, formato CSV. |
| `src/data/` | Almacén de estado, datos de mercado y la frontera con el núcleo nativo. La interfaz describe cambios (`Op`); nunca escribe SQL. El almacén está partido por temas en `src/data/store/` (`core` el estado y la cola de escritura, `boot`, `prices`, `cloud` carpeta de la nube y copias, `records` altas y ediciones, `fiscal` cierres y modelos 720/721, `history`, `update`, `derived`); `store.ts` solo los reexporta. |
| `src/charts/`, `src/ui/`, `src/features/`, `src/pages/` | Interfaz (React). Gráficos propios en HTML/SVG; tokens visuales en `src/styles.css`. |
| `src-tauri/` | Núcleo nativo en Rust, un módulo por tarea: `db.rs` (abrir, migrar, historial de cambios, lotes de escritura), `backup.rs` (copias y restauración), `cloud.rs` (la carpeta de la nube y qué equipo la usa), `net.rs` (red), `update.rs`, y `tests.rs`. Hace lo que la interfaz no puede: SQLite (lecturas y lotes de escritura en una transacción), HTTPS limitado a los servidores de datos (Deutsche Börse, BME, Nasdaq, fundinfo, Binance, Indexa Capital, Yahoo Finance, Financial Times y el BCE), leer y escribir los archivos de sincronización, guardar archivos y actualizar la app. |

- **Ojo**: las de las bolsas y fundinfo no son APIs documentadas, sino los servicios que usan sus propias webs; pueden cambiar sin aviso. Por eso existen el respaldo y la pantalla Activos.
- **Modo privado**: es solo visual. `src/ui/privacy.ts` marca `<html data-private>` y el CSS desenfoca lo que lleve la clase `.priv`; una cifra nueva hay que marcarla.
- **Un solo equipo**: no hay sincronización entre equipos. En la carpeta de la nube (`cloud.rs`) queda una copia de la base de datos que `cloud_sync` (`backup.rs`) renueva cuando cambia el último número del historial: al abrir, poco después de cada cambio (`whenChanged` en `store/core.ts`) y al cerrar la ventana.
  - `equipo.json` dice qué equipo usa Numo. Solo ese escribe en la carpeta; otro tiene que reclamarla (`cloud_claim`), y entonces la copia de hoy del anterior se aparta, no se pisa.
  - Lo que es de cada equipo va en `meta` con el prefijo `cloud:` (su identificador, su carpeta, qué copió por última vez): no viaja en las copias y se conserva al restaurar.
  - Todas las escrituras pasan por una cola (`exclusive` en `store/core.ts`); restaurar una copia se hace entero dentro de ella.
- **Copias de seguridad**: en `copias/`, junto a la base de datos, y en la carpeta de la nube. Se conservan 14 diarias, la última de cada uno de los 12 últimos meses, la última de cada año y las 10 últimas de cada otra clase (antes de actualizar, de sincronizar, de restaurar). Detalle en [datos.md](datos.md).
- **Historial de cambios**: lo escriben disparadores temporales que `install_audit` (`db.rs`) crea al abrir, a partir de las columnas de cada tabla de `LOGGED`. Una tabla nueva con datos del usuario se añade a esa lista y a `LOGGED_TABLES` en `src/data/backend.ts`.
- **Cifras del pasado**: `shared/engine/golden.test.ts` compara el motor con una cartera de referencia. Si falla, el cambio de cifras tiene que ser intencionado y explicarse (ver [decisiones.md](decisiones.md)). Las reglas fiscales que cambian por ley van con fecha en `shared/engine/tax.ts`.
- **Una sola instancia**: abrir Numo otra vez trae al frente la ventana abierta (no aplica con `NUMO_DATA_DIR`).
- **Token de Indexa**: se guarda en la tabla `meta` con el prefijo `secret:`; el núcleo nativo lo usa y la interfaz solo sabe si existe.
- **Datos de otra carpeta**: `NUMO_DATA_DIR=/otra/carpeta` usa otra carpeta de datos (pruebas). Hasta la 0.3 la app tenía otro nombre y otra carpeta de datos; la primera vez que se abre copia esa base de datos a la nueva y no toca la antigua.

## El nombre

La app se llama **Numo** en todo lo que enseña: ventana, textos, avisos, informes y documentación. El nombre del producto instalado (`productName` en `src-tauri/tauri.conf.json`) sigue siendo «Numo App», y por eso el paquete de macOS es `Numo App.app` y los instaladores llevan ese nombre. No se cambia a la ligera: en Windows el instalador usa ese nombre para decidir dónde instalar, así que una actualización con otro nombre dejaría dos copias, y al desinstalar la antigua se ofrece borrar los datos, que son compartidos.

## Pruebas de la app real

```
NUMO_SMOKE=1 NUMO_DATA_DIR=$(mktemp -d) <ruta a Numo App.app>/Contents/MacOS/numo-app
```

Abre la app contra una carpeta temporal, escribe y relee de SQLite, importa un CSV, cierra un ejercicio, comprueba el historial, hace la copia diaria y la de una carpeta de nube de mentira, restaura, consulta el BCE, imprime el resultado y se cierra. `NUMO_DEBUG=1` muestra cada petición de red. Para probar sin empaquetar: `pnpm tauri build --debug --no-bundle` y el ejecutable queda en `src-tauri/target/debug/numo-app`.

## Pruebas de pantallas

```
pnpm test:ui                    # todas las pantallas, tema claro y oscuro, ~40 s
pnpm test:ui --solo informes    # solo las que coincidan
```

No forma parte de las comprobaciones automáticas: se lanza a mano después de un cambio grande en la interfaz. Abre la cartera de ejemplo en un Chromium sin ventana, entra en cada pantalla en los dos temas, comprueba que no hay errores en la consola ni contenido que se desborde y recorre los flujos principales (nueva operación, activos, cuentas, informes, modo privado). Deja capturas en la carpeta temporal del sistema. Necesita un Chromium de Playwright (`pnpm exec playwright-core install chromium`) o la ruta a uno en `NUMO_CHROME`.

## Publicar una versión

Con todos los cambios ya subidos a `main`:

```
pnpm publicar            # parche: 0.1.0 → 0.1.1 (arreglos)
pnpm publicar minor      # 0.1.4 → 0.2.0 (funciones nuevas)
pnpm publicar major      # 0.9.2 → 1.0.0 (la versión redonda)
```

También desde la web de GitHub: Actions → «Publicar versión» → Run workflow. El flujo (`.github/workflows/release.yml`) sube el número en `package.json` (el único sitio donde está escrito; la app lo lee de ahí), pasa los tipos y los tests, crea la etiqueta `vX.Y.Z`, compila para los dos sistemas y publica la versión con sus instaladores, sus firmas y el `latest.json` que consultan las apps instaladas para actualizarse. En ese `latest.json` los instaladores van con su enlace de descarga directa (`github.com/…/releases/download/vX.Y.Z/…`), no con el de la API de GitHub, que sin cuenta admite pocas peticiones por hora. Si una compilación falla, la versión se queda en borrador: se relanza el trabajo fallido desde Actions. Al terminar, `git pull` trae el commit «Versión X.Y.Z».

Las actualizaciones se firman con una clave propia (no es un certificado de Apple ni de Microsoft): la mitad pública está en `src-tauri/tauri.conf.json` y la privada, en el secreto `TAURI_SIGNING_PRIVATE_KEY` del repositorio. Si esa clave se pierde, las apps ya instaladas no aceptarán más actualizaciones y habrá que reinstalarlas a mano.
