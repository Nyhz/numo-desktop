-- El reparto por regiones y sectores (Morningstar, versiones 0.4.11 a 0.4.13) se
-- ha retirado: se borra lo que guardó, que ya no usa nada.
DELETE FROM meta WHERE key LIKE 'regions:%';
