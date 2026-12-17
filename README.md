<p align="center">
  <img src="docs/banner.jpg" alt="Numo" width="100%">
</p>

<p align="center">
  <strong>Tu patrimonio, en tu ordenador.</strong><br>
  Inversiones, efectivo e inmuebles en una app de escritorio para macOS y Windows.<br>
  Sin cuentas de usuario, sin servidores, sin suscripción.
</p>

<p align="center">
  <a href="https://github.com/Nyhz/numo-desktop/releases/latest"><img src="https://img.shields.io/github/v/release/Nyhz/numo-desktop?label=versi%C3%B3n&color=222225" alt="Última versión"></a>
  <a href="https://github.com/Nyhz/numo-desktop/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Nyhz/numo-desktop/ci.yml?label=tests&color=222225" alt="Tests"></a>
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Windows-222225" alt="macOS y Windows">
</p>

<p align="center">
  <a href="https://github.com/Nyhz/numo-desktop/releases/latest"><strong>Descargar la última versión</strong></a>
</p>

![El Resumen de Numo con la cartera de ejemplo](docs/resumen.png)

## Qué es

Numo lleva la cuenta de lo que tienes y de cómo te va, con los datos guardados en un archivo de tu ordenador. Tú registras lo que haces (compras, ventas, dividendos, ingresos, tu vivienda y su hipoteca) y la app calcula el resto: posiciones, rentabilidad, plusvalías, reparto, cuadro de amortización y los extractos que pide Hacienda.

- **Todas tus cuentas juntas.** Brókers, bancos, fondos y exchanges, en varias divisas, con el efectivo de cada una.
- **Patrimonio neto de verdad.** La cartera, tu fondo de emergencia y lo que ya es tuyo de tus inmuebles, y cómo ha evolucionado.
- **Rentabilidad sin trampas.** Ponderada por tiempo y TIR anualizada, mes a mes, por posición y frente al índice que elijas (MSCI World, MSCI ACWI, S&P 500, Euro Stoxx 50, emergentes o uno de tus activos); de dónde viene la ganancia (precio, divisa, dividendos y comisiones); y el riesgo que la acompaña: caída desde máximos, volatilidad y peor día.
- **Precios al día sin pagar por ellos.** Acciones, ETF, fondos y criptomonedas se actualizan solos desde sus bolsas y gestoras; los tipos de cambio, del BCE.
- **Un plan de inversión.** Bloques con su peso objetivo, cuánto te alejas de él, dónde poner la próxima aportación y una proyección de a dónde llegarías, con un margen por si el mercado da algo menos o algo más, y cuánto podrías retirar al mes al llegar.
- **Tu vivienda y su hipoteca.** Cuánto es ya tuyo, cuánto llevas pagado y en qué, y el cuadro año a año con revisiones del tipo.
- **Los papeles de Hacienda.** Ventas emparejadas por FIFO, dividendos e intereses con sus retenciones, posiciones a cierre de ejercicio y pérdidas pendientes de compensar; todo exportable a Excel y CSV. Y si tienes que presentar los modelos 720 y 721 (bienes y criptomonedas en el extranjero), te avisa.
- **Modo privado.** Un clic (o la tecla `P`) emborrona importes y unidades para enseñar la app sin enseñar cuánto hay.
- **A salvo fuera de tu ordenador.** Una copia siempre al día en una carpeta de tu nube, sin servidor de por medio: si cambias de equipo o lo pierdes, con ella basta para seguir en otro.
- **Se actualiza sola.** Avisa cuando hay una versión nueva y la instala con un botón.

La app está en español y pensada para un inversor particular con residencia fiscal en España. La moneda de referencia es el euro.

## Capturas

| | |
|---|---|
| ![Posiciones](docs/posiciones.png) | ![Plan de inversión](docs/plan.png) |
| ![Inmuebles e hipoteca](docs/inmuebles.png) | ![Informe fiscal](docs/informes.png) |
| ![Rentabilidad frente al MSCI World](docs/rentabilidad.png) | ![Modo privado](docs/privado.png) |

Todas las capturas son de la cartera de ejemplo que trae la app (Ajustes → Cartera de ejemplo): entidades, empresas y cifras inventadas.

## Descargar e instalar

Los instaladores están en la [página de versiones](https://github.com/Nyhz/numo-desktop/releases/latest):

- **macOS** (Apple Silicon e Intel): descarga el `.dmg`, ábrelo y arrastra la app a Aplicaciones.
- **Windows** (64 bits): descarga el `-setup.exe` y ejecútalo.

No están firmados con certificados de pago, así que la primera vez el sistema avisa: en macOS, Ajustes del Sistema → Privacidad y seguridad → «Abrir igualmente»; en Windows, «Más información» → «Ejecutar de todas formas».

A partir de ahí **la app se actualiza sola**: al abrirla comprueba si hay una versión nueva y, si la hay, lo avisa arriba con un botón «Actualizar». También en Ajustes → Versión → «Buscar actualizaciones». Cada actualización va firmada y la app solo instala lo que lleva esa firma. Tus datos se conservan siempre.

¿Solo quieres mirar? Ajustes → «Ver la cartera de ejemplo» carga una cartera inventada sin tocar nada tuyo.

## Privacidad

- Tus datos están en un archivo SQLite en tu ordenador. No hay cuentas de usuario, ni servidor propio, ni telemetría.
- La app solo se conecta a las fuentes de precios (Deutsche Börse, BME, Nasdaq, fundinfo y Binance, con Yahoo Finance y Financial Times de respaldo), al BCE para los tipos de cambio, a GitHub para saber si hay una versión nueva y, si pones tu token, a Indexa Capital. A las fuentes de precios solo les envía símbolos y divisas, nunca importes ni posiciones.
- La app no puede conectarse a ningún otro sitio: la lista de servidores permitidos es fija.

## Pantallas

| Pantalla | Qué responde |
|---|---|
| Resumen | Tu patrimonio neto (la cartera, el fondo de emergencia y lo que ya es tuyo de los inmuebles), cuánto has puesto y cuánto ha ganado; qué tienes (por tipo, todo el patrimonio) y en qué divisas está la cartera; la rentabilidad frente al índice que elijas y de dónde viene la ganancia del periodo, en total y posición a posición. |
| Posiciones | Qué tienes, cuánto pesa cada cosa y cuánto gana o pierde; se descarga en PDF (con gráficos), Excel o CSV. |
| Operaciones | El libro de operaciones y el flujo de efectivo; importar y exportar. |
| Plan | Cuánto te alejas de tu reparto objetivo, dónde poner la próxima aportación y a dónde llegarías con una aportación y una rentabilidad dadas: tres escenarios y lo que podrías retirar al mes en cada uno. |
| Inmuebles | Cuánto es ya tuyo, cuánto llevas pagado y en qué, y cuánto queda. |
| Informes | Lo que pide Hacienda por ejercicio: ventas emparejadas, rendimientos, posiciones a cierre y pérdidas pendientes de compensar. En «Bienes en el extranjero», si toca presentar los modelos 720 y 721. |
| Activos | Lo que tienes en cartera: de qué día es cada precio, de dónde sale y qué no se está actualizando. Lo que vendes entero se archiva solo (conserva su historia, pero sale de la lista y deja de actualizarse) y vuelve al comprarlo. |
| Cuentas · Ajustes | Cuentas, copias de seguridad, conexiones con servicios de datos, actualización de la app, tema y color de acento. |

**Modo privado.** El ojo de la barra lateral (o la tecla `P`) emborrona importes, saldos y unidades en todas las pantallas, para enseñar la app sin enseñar cuánto hay; porcentajes, precios de mercado y fechas se siguen viendo. Se recuerda entre aperturas y no afecta a los datos ni a lo que se exporta.

Al abrir, una breve animación acompaña a la actualización de precios y termina con una onda que sale del logo y se convierte en la curva de tu cartera. Se salta con un clic y no se muestra si el sistema pide reducir el movimiento.

## Cómo calcula

Una idea manda sobre todo lo demás: **solo se guarda lo que tú registras** (cuentas, activos, operaciones, bloques del plan, inmuebles e hipotecas) y los datos de mercado descargados. Posiciones, lotes, plusvalías, rentabilidades, cuadros de amortización e informes se calculan al vuelo cada vez; no hay tablas derivadas que puedan desincronizarse.

- **Moneda de referencia: EUR.** Cada operación guarda su importe en su divisa y el tipo de cambio de ese día (por defecto, el de referencia del BCE; editable).
- **FIFO global por valor**, no por cuenta: las ventas consumen las compras más antiguas del mismo activo aunque estén en otra entidad.
- **Traspasos** entre fondos: no son una venta; el destino hereda fecha y coste de adquisición.
- **Splits**: las operaciones se registran tal como se ejecutaron; las unidades se ajustan solas.
- **Rentabilidad**: TWR (ponderada por tiempo) para el porcentaje y TIR anualizada (ponderada por dinero).
- **Índice de referencia**: en el Resumen, modo «Rentabilidad», el nombre del índice en la leyenda es un desplegable. Los índices se siguen con un ETF de acumulación que cotiza en euros en Xetra (dividendos dentro, como en tu rentabilidad); a la bolsa solo viaja el ISIN de ese ETF. También puedes comparar con uno de tus activos (con los precios que ya hay guardados, sin descargar nada) o no comparar. Se recuerda en el equipo.
- **De dónde viene la ganancia**: la ganancia del periodo elegido, repartida en precio (lo que han subido o bajado los activos en su propia divisa), divisa (lo que ha puesto o quitado el cambio frente al euro), dividendos e intereses (netos de retención) y comisiones. Las cuatro partes suman la ganancia del periodo. Un fondo o un ETF que cotiza en euros no tiene efecto divisa aunque invierta fuera: el cambio llega ya dentro de su precio.
- **Proyección**: una cuenta, no una predicción. El margen repite la cuenta con esos puntos de rentabilidad de menos y de más cada año (no es una probabilidad, ni una simulación). Lo que «podrías retirar al mes» es el 3 %, el 3,5 % o el 4 % anual de la cartera, entre doce: no cuenta los inmuebles ni el fondo de emergencia, ni impuestos.
- **Precios**: cada activo tiene una fuente, todas gratuitas y sin cupo diario. Los cotizados se piden a su propia bolsa: Deutsche Börse (Xetra, por ISIN), BME (Madrid, por ISIN) y Nasdaq (EE. UU., por ticker); los fondos, a fundinfo (por ISIN); las criptomonedas, a Binance; el plan o la cartera de Indexa Capital, a su API con tu token de solo lectura. Si la fuente de un activo falla, o responde pero va con retraso (ya hay sesiones cerradas después de su último precio), se usa un respaldo (Yahoo Finance para cotizados, Financial Times para fondos) y queda anotado. Las fuentes se consultan a la vez, cada una con su cola; si una está caída, en esa actualización no se insiste: el resto de sus activos va directo al respaldo. También se puede elegir Yahoo, Financial Times o precio manual. Se actualizan al abrir la app (si han pasado más de 6 horas) para todos los activos dados de alta, con o sin posición. Al añadir un activo se comprueba que su fuente da precio; cada fallo queda anotado por activo y se ve en Activos. Cambiar un activo de fuente conserva su histórico.
- **Token de Indexa**: se pone en Ajustes → Conexiones. Se guarda en la base de datos local. Va dentro de las copias automáticas (también las de la carpeta de la nube), no en la que se guarda a mano.
- **Cierre de ejercicio**: cuando ya has presentado la declaración de un año, Informes → «Cerrar ejercicio» guarda sus cifras y el informe en Excel. Desde entonces, cambiar una operación de ese año pide confirmación, y si las cifras dejan de coincidir con las del cierre (por una edición o por una versión nueva de la app), Numo lo avisa y enseña la diferencia.
- **Retenciones**: se aplica el tipo que regía en la fecha de cada cobro (19 % desde 2016).
- **Fondo de emergencia**: una cuenta de ese tipo cuenta para el patrimonio, pero queda fuera de la cartera y de su rentabilidad, porque es dinero que no se invierte. Posiciones enseña su saldo, los intereses del último año y lo que renta de verdad: intereses brutos entre saldo medio, anualizado, comparable con la TAE del banco. En Informes sí entra, porque sus intereses tributan. Al apuntar un interés se escribe lo que llega a la cuenta, como lo ingresa el banco; Numo deduce el bruto y la retención del 19 % (o ninguna, si esa cuenta no retiene) y guarda las dos cosas.
- **Plan**: la aportación va entera al bloque más retrasado (al que hoy le faltan más euros), en una sola operación para ahorrar comisiones, aunque lo deje por encima de su objetivo. Nunca propone vender.
- **Hipoteca**: amortización francesa; el cuadro se deriva de las condiciones y de los eventos (revisión del tipo, cuota real).
- **Modelos 720 y 721**: cuenta lo que hay en entidades de fuera de España según el país de cada cuenta (no el del ISIN), por bloques: cuentas y valores y fondos (720) y criptomonedas (721). Avisa la primera vez que un bloque supera 50.000 € a 31 de diciembre (en las cuentas, también el saldo medio del cuarto trimestre); después, si sube más de 20.000 € desde la última declaración o si se deja de tener algo declarado. Del 1 de enero al 31 de marzo lo avisa también el menú, hasta que confirmas que lo has presentado; lo confirmado es la referencia de los años siguientes. Los inmuebles en el extranjero no se tienen en cuenta.
- Numo **no calcula impuestos**. El informe anual entrega los datos, avisa de pérdidas con recompra cercana y lleva una cuenta orientativa de las pérdidas pendientes de compensar, sin decidir nada.

## Cambiar de equipo

Numo se usa en **un solo equipo a la vez**. Sus datos están en ese equipo, y en una carpeta de tu nube queda lo necesario para seguir en otro: Ajustes → Copia en la nube → «Elegir carpeta…», con una carpeta de Proton Drive, iCloud, OneDrive, Dropbox… La app crea dentro una carpeta `numo-app` con las copias de la base de datos (`copias/`), el informe de cada ejercicio cerrado (`ejercicios/`) y un `LEEME.txt` que lo explica.

- La copia de hoy se renueva poco después de cada cambio y al cerrar la app. Lleva todo: registros, ajustes, historial de cambios y la clave de Conexiones.
- **Ordenador nuevo, o el anterior se ha perdido**: instala Numo, espera a que tu servicio de nube traiga la carpeta y pulsa «Ya usaba Numo: recuperar mis datos» en la pantalla de bienvenida. Numo restaura la copia más reciente y ese equipo pasa a ser el que la usa.
- Si un día abres Numo en el equipo anterior, avisa de que sus datos pueden estar atrasados y no escribe nada en la carpeta hasta que digas con cuáles sigues: traer la última copia, o quedarte con lo de ese equipo.
- Conviene marcar la carpeta como «disponible sin conexión» en el servicio de nube, para que los archivos estén siempre en disco.

## Datos y copias

- Base de datos: `~/Library/Application Support/app.numo.desktop/numo.db` en macOS; `%APPDATA%\app.numo.desktop\numo.db` en Windows.
- Copia diaria automática en la carpeta `copias/` de al lado y, si hay carpeta de la nube, también allí (esa se renueva con cada cambio). Se conservan las de las dos últimas semanas, la última de cada mes del último año y la última de cada año, para siempre.
- **Historial de cambios** (Ajustes y Operaciones): cada alta, edición y borrado, con lo que había antes. Una operación borrada o cambiada por error se recupera desde ahí.
- El formato de todo está en [docs/datos.md](docs/datos.md): la base de datos y sus copias son SQLite, legibles sin la app.
- Ajustes → «Guardar una copia…» y «Exportar todas las operaciones» (un CSV legible).
- Ajustes → «Restaurar…» vuelve a una de las copias (las de ese equipo o las de la nube) o a una que guardaste. Antes guarda una copia de lo que hay, y conserva las claves y la carpeta de la nube de ese equipo. Una app recién instalada y vacía puede importar un CSV con ese formato desde su pantalla de bienvenida.

## Licencia

[MIT](LICENSE). Puedes usar, modificar y redistribuir el código; se entrega tal cual, sin garantía. Numo no es asesoramiento financiero ni fiscal.
