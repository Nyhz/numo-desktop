# Decisiones

Por qué Numo está hecho como está. Cada entrada es una decisión que alguien querrá deshacer algún día: antes de hacerlo, que lea el motivo.

## Solo se guarda lo que se registra

Posiciones, lotes, plusvalías, rentabilidades, cuadros de amortización e informes se calculan cada vez a partir del libro de operaciones. No hay tablas derivadas que puedan quedar desfasadas, y un arreglo en el cálculo corrige de golpe todo el pasado.

El precio: un cambio en el motor puede mover cifras de años ya declarados. De ahí las dos decisiones siguientes.

## La cartera de referencia

`shared/engine/golden/` contiene una cartera inventada con todos los casos raros (varias divisas, splits, traspasos, ventas parciales, pérdidas con recompra, retenciones en origen) y el resultado exacto que da el motor para cada año. `golden.test.ts` falla si una sola cifra cambia.

Regla: **si esa prueba falla, el cambio de cifras tiene que ser intencionado**. Se regeneran los resultados (`pnpm test golden -u`), se revisa la diferencia línea a línea y se explica en el commit. Nunca se regenera para que «pase».

## Cierre de ejercicio

Cerrar un ejercicio guarda sus cifras (totales y cada línea de ganancias y rentas) y el informe en Excel. Desde entonces:

- cambiar o borrar una operación de ese año pide confirmación;
- si las cifras calculadas dejan de coincidir con las guardadas (por una edición o por una versión nueva que calcula distinto), Informes y el menú lo avisan y enseñan la diferencia.

El cierre no bloquea: avisa. Un error descubierto tarde tiene que poder corregirse, y entonces se dan por buenas las cifras nuevas a sabiendas. Solo se puede cerrar un año terminado.

## Historial de cambios con disparadores temporales

Cada alta, edición y borrado queda en la tabla `changes` con la fila de antes y la de después. Lo escriben disparadores de SQLite que la app crea en cada arranque a partir de las columnas reales de cada tabla (son `TEMP`: no se guardan en el archivo).

- Se eligieron disparadores y no código en la interfaz porque así no se escapa ninguna vía de escritura: ediciones, importaciones y borrados en cascada.
- Se regeneran al abrir para que una migración que añade una columna no tenga que acordarse del historial.
- El historial va dentro de la base de datos, así que viaja en las copias: al cambiar de equipo se conserva entero.

## Reglas fiscales con fecha

Los tipos y límites que cambian por ley (retención sobre intereses y dividendos, límite de compensación entre ganancias y rentas, años para compensar pérdidas) están en `shared/engine/tax.ts` en función de la fecha. Una ley nueva añade un tramo; no se cambia el valor anterior, porque los años pasados se siguen calculando con la regla que regía.

## Un solo equipo a la vez, sin sincronización

Hasta la 0.4 Numo se sincronizaba entre varios equipos: cada uno publicaba un JSON con todo lo que sabía en una carpeta de la nube y, registro a registro, ganaba el cambio más reciente. Funcionaba, pero era la parte más delicada del código (mezcla de cambios, borrados, relojes desajustados, cifrado de los archivos) y su único usuario no la necesita: lleva Numo en un ordenador y, si un día lo abre en otro, es porque cambia de ordenador.

Desde la 0.5:

- los datos viven en la base de datos de un equipo y en la carpeta de la nube queda **una copia siempre al día** (se renueva tras cada cambio y al cerrar);
- cambiar de equipo es restaurar esa copia en el nuevo;
- `equipo.json`, en la carpeta, dice qué equipo usa Numo, y solo ese escribe en ella. Es lo que evita el único accidente posible: abrir el ordenador antiguo y que sus datos atrasados pisen las copias del nuevo.

No hay servidor que mantener, pagar o que pueda cerrar, y sirve cualquier servicio que sincronice carpetas. La base de datos en uso nunca está en la carpeta de la nube (SQLite sobre una carpeta sincronizada acaba corrompiéndose): lo que va allí es una copia ya cerrada y comprobada.

Si algún día hiciera falta volver a usar Numo en dos equipos a la vez, la sincronización está en el historial del repositorio (hasta la versión 0.4.25, `src/data/sync.ts`).

## Las copias de la nube llevan las claves

La carpeta de la nube tiene que bastar para rehacer la app entera en un equipo nuevo, así que la copia lleva también el token de Indexa. Su seguridad es la del servicio de nube elegido.

Por lo mismo, las claves están en la base de datos y no en el llavero del sistema: el llavero no viaja con las copias.

## Conservación de copias por tramos

Catorce diarias, doce mensuales y una anual para siempre. Un error que pasa desapercibido meses (una operación borrada sin querer) sigue teniendo una copia anterior a él, y el coste es mínimo: la base de datos de una vida de inversor ocupa pocos megas.

## Nada de telemetría ni de cuentas

La app no tiene servidor propio. Solo habla con las fuentes de precios, con el BCE y con GitHub para actualizarse; la lista está cerrada en el núcleo nativo (`src-tauri/src/net.rs`).
