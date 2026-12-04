# Los datos de Numo

Dónde está cada cosa, en qué formato y cómo recuperarla sin la app. Este documento existe para que tus datos sigan siendo tuyos dentro de veinte años, funcione Numo o no.

## Dónde vive cada cosa

| Qué | Dónde | Formato |
|---|---|---|
| La base de datos | `~/Library/Application Support/app.numo.desktop/numo.db` (macOS) · `%APPDATA%\app.numo.desktop\numo.db` (Windows) | SQLite |
| Copias de este equipo | carpeta `copias/` junto a la base de datos | SQLite |
| Carpeta de la nube (si se ha elegido una en Ajustes → Copia en la nube) | `<tu nube>/numo-app/` | ver abajo |

Numo se usa en un solo equipo a la vez: los datos viven en su base de datos, y la carpeta de la nube guarda lo necesario para seguir en otro. La mantiene la app:

```
numo-app/
  LEEME.txt          qué es cada cosa y cómo recuperar los datos (lo escribe la app)
  copias/            numo-AAAA-MM-DD.db, copias de la base de datos
  ejercicios/        numo-informe-AAAA.xlsx, el informe de cada ejercicio cerrado
  equipo.json        qué equipo usa Numo ahora: { "id", "name", "since" }
  claves/            no la toca la app: es tuya (por ejemplo, la clave de firma de las actualizaciones)
```

Solo escribe en la carpeta el equipo que figura en `equipo.json`. Si Numo se abre en otro que ya tenía datos (el ordenador anterior, por ejemplo), avisa y no sube nada hasta que el usuario elija: traer la última copia de la nube, o seguir con los datos de ese equipo. En el segundo caso la copia de hoy del otro equipo no se pisa: se aparta como `numo-AAAA-MM-DD-del-otro-equipo-<número>.db`.

## Copias de seguridad

- **Cuándo, en el equipo**: una al día, al abrir la app o al volver a su ventana si ha cambiado el día. Además, una con etiqueta antes de cada operación delicada: `antes-de-actualizar` (cuando una versión nueva va a cambiar la estructura de la base de datos) y `antes-de-restaurar`.
- **Cuándo, en la nube**: la copia de hoy se renueva al abrir la app, unos segundos después de cada cambio en tus registros y al cerrarla. Lo que se pierde si el equipo desaparece es, como mucho, lo de esos segundos.
- **Cuáles se conservan**: las diarias de las dos últimas semanas, la última de cada uno de los doce últimos meses y **la última de cada año, para siempre**. De cada clase con etiqueta, las diez últimas.
- **Comprobadas**: cada copia se abre y pasa `PRAGMA quick_check` antes de darse por buena. La base de datos pasa la misma comprobación cada vez que se abre la app.
- **Qué lleva la de la nube**: todo (registros, ajustes, historial de cambios, datos de mercado y las claves de Conexiones), salvo lo que es del equipo que la hizo: su identificador y dónde tiene la carpeta. Es SQLite sin cifrar: su seguridad es la de tu servicio de nube.
- **Si algo falla** (la carpeta de la nube no está, el disco está lleno, la copia no supera la comprobación), lo avisa el menú y lo detalla Ajustes → Tus datos.
- La copia que se guarda a mano («Guardar una copia…») no lleva claves: es la que se puede enseñar.

## Seguir en otro equipo

1. Instala Numo y espera a que tu servicio de nube traiga la carpeta `numo-app` a ese equipo (márcala como «disponible sin conexión»).
2. En la pantalla de bienvenida, «Ya usaba Numo: recuperar mis datos», y elige la carpeta `numo-app` (o la que la contiene).
3. Numo restaura la copia más reciente de `numo-app/copias/` y ese equipo pasa a ser el que usa la carpeta.

Si la base de datos de un equipo se estropea y no se abre, la pantalla de error ofrece «Restaurar una copia…». El archivo estropeado no se borra: se aparta como `numo-no-se-abria-<número>.db`.

Una base de datos creada por una versión de Numo más nueva que la instalada no se toca: la app pide actualizarse.

## La base de datos

SQLite con claves foráneas activas. La versión del esquema está en `PRAGMA user_version` y sube con cada archivo de `src-tauri/migrations/`. Las fechas son texto `AAAA-MM-DD`; los instantes, ISO 8601 en UTC; los importes, números en la divisa que indica su columna.

| Tabla | Qué guarda |
|---|---|
| `accounts` | Cuentas: bróker, exchange, banco, fondo de emergencia. `country` decide qué cuenta para los modelos 720 y 721. |
| `assets` | Activos: nombre, tipo, símbolo, ISIN, divisa, fuente de precios, bloque del plan. |
| `txs` | **El libro de operaciones**, lo único de lo que sale todo lo demás: compras, ventas, dividendos, intereses, ingresos, retiradas, traspasos. Importe y precio en `currency`; `fx_rate` son unidades de esa divisa por euro el día de la operación; `fee` en `fee_currency`; `tax_source` y `tax_home`, las retenciones en origen y en España. |
| `prices`, `fx`, `splits` | Datos de mercado descargados: cierre diario por activo, tipo de cambio del BCE por divisa y splits. Se pueden volver a descargar. |
| `goals` | Bloques del plan y su peso objetivo. |
| `properties`, `mortgages`, `mortgage_events`, `property_valuations` | Inmuebles, su hipoteca, sus revisiones y amortizaciones, y sus tasaciones. |
| `foreign_filings` | Modelos 720 y 721 que has dicho haber presentado, con lo declarado. |
| `year_closings` | Ejercicios cerrados: `figures` es un JSON con los totales y cada línea de ganancias y de rentas tal como estaban el día del cierre. |
| `changes` | **Historial de cambios**: una fila por cada alta, edición o borrado en las tablas anteriores (salvo las de mercado), con la fila de antes y la de después en JSON, cuándo ocurrió y qué se guardó junto (`batch`). |
| `meta` | Ajustes en pares clave-valor. Las claves `secret:*` son tokens de servicios de datos; las `cloud:*`, lo que es de ese equipo (su identificador y su carpeta de la nube). |

No hay tablas derivadas: posiciones, lotes, plusvalías, rentabilidades e informes se calculan cada vez a partir de `txs` y los datos de mercado.

Para leer tus operaciones sin la app:

```
sqlite3 numo-2040-12-31.db "SELECT date, type, quantity, price, amount, currency FROM txs ORDER BY date"
```

El historial se escribe con disparadores que la app instala al abrir la base de datos (`install_audit` en `src-tauri/src/db.rs`), generados a partir de las columnas de cada tabla: una columna nueva queda registrada sin tocar nada más. Un cambio hecho con otra herramienta, con la app cerrada, no queda en el historial.

## Lo que quedó de la sincronización entre equipos

Hasta la versión 0.4 Numo podía usarse en varios equipos a la vez: cada uno dejaba en la carpeta un JSON con sus registros (`<id del equipo>.json`) y se mezclaban registro a registro. Desde la 0.5 se usa en un solo equipo y esos archivos ya no se leen ni se escriben. Si queda alguno en tu carpeta, es una foto de tus datos de entonces en JSON legible (`records.txs` son las operaciones): se puede borrar cuando la carpeta tenga ya copias en `copias/`.

## Los informes de ejercicios cerrados

Al cerrar un ejercicio en Informes se guarda en `ejercicios/` el mismo Excel que da «Descargar informe en Excel», con todas las cuentas. Es la constancia de lo que se declaró: no depende de que la app siga calculando igual dentro de diez años. Si después se dan por buenas otras cifras, el archivo se sustituye.
