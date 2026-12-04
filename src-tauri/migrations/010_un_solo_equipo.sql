-- Numo pasa a usarse en un solo equipo a la vez. Desaparece la sincronización
-- entre equipos (un archivo por equipo, con la hora de cada cambio) y queda la
-- copia de la base de datos en la carpeta de la nube, que basta para seguir en
-- otro equipo (ver cloud.rs y backup.rs).
DROP TABLE IF EXISTS sync_stamps;

-- La carpeta elegida se conserva: ahora es donde van las copias.
UPDATE meta SET key = 'cloud:dir' WHERE key = 'sync:dir';

-- Lo demás era de la sincronización: la identidad del equipo en ella, su
-- contraseña de cifrado y las marcas con las que viajaban los precios.
DELETE FROM meta
 WHERE key LIKE 'sync:%' OR key = 'secret:sync' OR key LIKE 'history:%' OR key LIKE 'pricemarks:%';
