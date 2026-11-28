-- País donde se retienen los dividendos de un activo. Vacío = el del ISIN, que no
-- siempre acierta (un ADR de una empresa china lleva ISIN de EE. UU.).
ALTER TABLE assets ADD COLUMN tax_country TEXT;
