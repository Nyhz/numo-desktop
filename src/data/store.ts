// El almacén de la app, reunido: las pantallas importan de aquí. Cada tema vive
// en su módulo de `./store/`.
//
//   core      estado, suscripción y la única puerta por la que se guardan cambios
//   boot      arranque
//   prices    precios, tipos de cambio, índice de referencia y claves de servicios
//   cloud     la carpeta de la nube, las copias y restaurar
//   update    versiones nuevas de la app
//   records   cuentas, activos, operaciones, plan e inmuebles
//   fiscal    modelos 720 y 721, y cierre de ejercicios
//   history   historial de cambios
//   derived   todo lo que se calcula a partir de los datos

export { RANGES, backend, getApp, isExample, setDemo, setLoaded, setRange, setScope, setSplashPhase, useApp } from "./store/core.ts";
export type { RangeKey, Result, SplashPhase, UpdateState } from "./store/core.ts";
export * from "./store/boot.ts";
export * from "./store/prices.ts";
export * from "./store/cloud.ts";
export * from "./store/update.ts";
export * from "./store/records.ts";
export * from "./store/fiscal.ts";
export * from "./store/history.ts";
export * from "./store/derived.ts";
