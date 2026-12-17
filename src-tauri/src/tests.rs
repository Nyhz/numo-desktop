//! Tests del núcleo nativo.

use std::{fs, path::Path, time::Duration};

use rusqlite::{
    types::{Value as SqlValue, ValueRef},
    Connection,
};
use serde_json::{json, Value};

use crate::{backup::*, cloud::*, db::*, net::*};


#[test]
fn a_damaged_database_is_reported_instead_of_crashing() {
    let dir = std::env::temp_dir().join(format!("numo-broken-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("numo.db"), vec![0x5au8; 8192]).unwrap();
    assert!(init_db(&dir).is_err());
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn backups_are_pruned_per_class_and_dailies_survive_a_busy_day() {
    let dir = std::env::temp_dir().join(format!("numo-prune-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    for d in 1..=20 {
        fs::write(dir.join(format!("numo-2026-10-{d:02}.db")), "").unwrap();
    }
    // Un día con muchas copias de la misma clase.
    for i in 0..25 {
        fs::write(dir.join(format!("numo-2026-10-20-antes-de-actualizar-{}.db", 1_000 + i)), "").unwrap();
    }
    fs::write(dir.join("numo-2026-10-20-antes-de-restaurar-5.db"), "").unwrap();
    fs::write(dir.join("mi-copia.db"), "").unwrap();
    prune_backups(&dir);
    let names: Vec<String> = fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    let daily = names.iter().filter(|n| backup_class(n) == Some(None)).count();
    let labelled: Vec<&String> = names.iter().filter(|n| n.contains("actualizar")).collect();
    assert_eq!(daily, 14);
    assert!(names.contains(&"numo-2026-10-07.db".to_owned()) && !names.contains(&"numo-2026-10-06.db".to_owned()));
    assert_eq!(labelled.len(), 10);
    assert!(names.contains(&"numo-2026-10-20-antes-de-actualizar-1024.db".to_owned()));
    assert!(!names.contains(&"numo-2026-10-20-antes-de-actualizar-1014.db".to_owned()));
    assert!(names.contains(&"numo-2026-10-20-antes-de-restaurar-5.db".to_owned()));
    assert!(names.contains(&"mi-copia.db".to_owned()));
    let _ = fs::remove_dir_all(&dir);
}

fn memory_db() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
    migrate(&mut conn).unwrap();
    install_audit(&conn).unwrap();
    conn
}

fn stmt(sql: &str, params: Vec<Value>) -> Statement {
    Statement {
        sql: sql.into(),
        params,
        many: None,
    }
}

const NEW_ACCOUNT: &str = "INSERT INTO accounts (id, name, kind, currency, color, created_at) VALUES (?1, ?2, 'broker', 'EUR', 1, '2024-01-01')";

#[test]
fn migrations_are_idempotent() {
    let mut conn = memory_db();
    migrate(&mut conn).unwrap();
    let v: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
    assert_eq!(v as usize, MIGRATIONS.len());
}

#[test]
fn deleting_a_property_removes_its_mortgage_and_events() {
    let conn = memory_db();
    conn.execute_batch(
        "INSERT INTO properties (id, name, purchase_date, purchase_price, created_at) VALUES ('p', 'Casa', '2024-01-01', 100, 'x');
         INSERT INTO mortgages (id, property_id, principal, rate_type, rate_pct, term_months, first_payment_date, created_at) VALUES ('m', 'p', 80, 'fixed', 3, 360, '2024-02-01', 'x');
         INSERT INTO mortgage_events (id, mortgage_id, date, type, amount, created_at) VALUES ('e', 'm', '2025-01-01', 'early_repayment', 10, 'x');
         INSERT INTO property_valuations (id, property_id, date, value) VALUES ('v', 'p', '2025-01-01', 120);
         INSERT INTO goals (id, name, target_pct, color, created_at) VALUES ('g', 'Global', 50, 1, 'x');
         INSERT INTO assets (id, name, kind, currency, price_source, created_at, goal_id) VALUES ('a', 'ETF', 'etf', 'EUR', 'manual', 'x', 'g');
         DELETE FROM properties WHERE id = 'p';
         DELETE FROM goals WHERE id = 'g';",
    )
    .unwrap();
    let count = |t: &str| -> i64 { conn.query_row(&format!("SELECT COUNT(*) FROM {t}"), [], |r| r.get(0)).unwrap() };
    assert_eq!(count("mortgages") + count("mortgage_events") + count("property_valuations"), 0);
    let goal: Option<String> = conn.query_row("SELECT goal_id FROM assets WHERE id = 'a'", [], |r| r.get(0)).unwrap();
    assert_eq!(goal, None, "al borrar un bloque el activo queda sin asignar, no se borra");
}

#[test]
fn bank_accounts_become_emergency_funds_or_brokers() {
    let conn = memory_db();
    conn.execute_batch(
        "INSERT INTO accounts (id, name, kind, currency, color, track_cash, created_at) VALUES
           ('ahorro', 'Cuenta remunerada', 'bank', 'EUR', 1, 0, 'x'),
           ('fondos', 'Banco con fondos', 'bank', 'EUR', 2, 0, 'x'),
           ('broker', 'Bróker', 'broker', 'EUR', 3, 0, 'x');
         INSERT INTO assets (id, name, kind, currency, price_source, created_at) VALUES ('a', 'Fondo', 'fund', 'EUR', 'manual', 'x');
         INSERT INTO txs (id, date, type, account_id, amount, currency, fee_currency, created_at) VALUES ('t1', '2024-01-01', 'deposit', 'ahorro', 100, 'EUR', 'EUR', 'x');
         INSERT INTO txs (id, date, type, account_id, asset_id, quantity, price, currency, fee_currency, created_at) VALUES ('t2', '2024-01-01', 'buy', 'fondos', 'a', 1, 10, 'EUR', 'EUR', 'x');",
    )
    .unwrap();
    // La migración ya se aplicó sobre la base vacía; aquí se repite sobre datos de antes.
    conn.execute_batch(MIGRATIONS[3]).unwrap();
    let kind = |id: &str| -> (String, i64) { conn.query_row("SELECT kind, track_cash FROM accounts WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap() };
    assert_eq!(kind("ahorro"), ("emergency".to_owned(), 1), "sin inversiones: fondo de emergencia, con su saldo");
    assert_eq!(kind("fondos"), ("broker".to_owned(), 0), "con inversiones: bróker");
    assert_eq!(kind("broker"), ("broker".to_owned(), 0));
}

#[test]
fn only_emergency_funds_hold_cash() {
    let conn = memory_db();
    conn.execute_batch(
        "INSERT INTO accounts (id, name, kind, currency, color, track_cash, created_at) VALUES
           ('fondo', 'Fondo', 'emergency', 'EUR', 1, 0, 'x'),
           ('broker', 'Bróker', 'broker', 'EUR', 2, 1, 'x'),
           ('cripto', 'Cripto', 'crypto', 'EUR', 3, 1, 'x'),
           ('plan', 'Plan', 'pension', 'EUR', 4, 1, 'x'),
           ('otra', 'Otra', 'other', 'EUR', 5, 1, 'x');",
    )
    .unwrap();
    conn.execute_batch(MIGRATIONS[4]).unwrap();
    let cash = |id: &str| -> i64 { conn.query_row("SELECT track_cash FROM accounts WHERE id = ?1", [id], |r| r.get(0)).unwrap() };
    assert_eq!(cash("fondo"), 1);
    for id in ["broker", "cripto", "plan", "otra"] {
        assert_eq!(cash(id), 0, "{id} no lleva efectivo");
    }
}

#[test]
fn batch_is_all_or_nothing() {
    let mut conn = memory_db();
    let bad = vec![
        stmt(NEW_ACCOUNT, vec![json!("a1"), json!("Uno")]),
        // Viola la clave foránea: la cuenta «nope» no existe.
        stmt(
            "INSERT INTO txs (id, date, type, account_id, currency, fee_currency, created_at) VALUES ('t1', '2024-01-01', 'deposit', 'nope', 'EUR', 'EUR', 'x')",
            vec![],
        ),
    ];
    assert!(run_batch(&mut conn, &bad).is_err());
    let n: i64 = conn.query_row("SELECT COUNT(*) FROM accounts", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 0, "la cuenta no debe quedar guardada si falla el lote");
}

#[test]
fn many_runs_once_per_row_and_upserts() {
    let mut conn = memory_db();
    run_batch(
        &mut conn,
        &[Statement {
            sql: "INSERT INTO fx (currency, date, rate) VALUES (?1, ?2, ?3) ON CONFLICT(currency, date) DO UPDATE SET rate = excluded.rate".into(),
            params: vec![],
            many: Some(vec![
                vec![json!("USD"), json!("2024-01-02"), json!(1.09)],
                vec![json!("USD"), json!("2024-01-03"), json!(1)],
                vec![json!("USD"), json!("2024-01-02"), json!(1.1)],
            ]),
        }],
    )
    .unwrap();
    let (n, rate): (i64, f64) = conn
        .query_row(
            "SELECT COUNT(*), MAX(rate) FROM fx WHERE currency = 'USD'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(n, 2);
    assert_eq!(rate, 1.1);
}

#[test]
fn values_round_trip() {
    assert_eq!(to_sql(&json!(true)), SqlValue::Integer(1));
    assert_eq!(to_sql(&json!(1.5)), SqlValue::Real(1.5));
    assert_eq!(to_sql(&json!(null)), SqlValue::Null);
    assert_eq!(from_sql(ValueRef::Real(2.5)), json!(2.5));
    assert_eq!(from_sql(ValueRef::Text(b"hola")), json!("hola"));
}

#[test]
fn only_market_hosts_are_reachable() {
    assert!(check_url("https://query1.finance.yahoo.com/v8/finance/chart/AAPL").is_ok());
    assert!(check_url("https://data-api.ecb.europa.eu/service/data/EXR").is_ok());
    assert!(check_url("https://markets.ft.com/data/funds/tearsheet/summary?s=X").is_ok());
    assert!(check_url("https://api.live.deutsche-boerse.com/v1/tradingview/history?symbol=XETR:X").is_ok());
    assert!(check_url("https://live.deutsche-boerse.com/main.js").is_err(), "su web solo la lee el núcleo, para la firma");
    assert!(check_url("https://apiweb.bolsasymercados.es/Market/v1/EQ/LastHistoricalSharesPrices?isin=X").is_ok());
    assert!(check_url("https://api.nasdaq.com/api/quote/GOOG/historical").is_ok());
    assert!(check_url("https://www.fundinfo.com/en/ES-priv/LandingPage/Data?query=X").is_ok());
    assert!(check_url("https://eodhd.com/api/eod/VWCE.XETRA").is_err());
    assert!(check_url("https://data-api.binance.vision/api/v3/klines").is_ok());
    assert!(check_url("https://api.indexacapital.com/users/me").is_ok());
    assert!(check_url("https://api.binance.com/api/v3/klines").is_err());
    assert!(check_url("https://lt.morningstar.com/api/rest.svc/x/security/screener").is_err());
    assert!(check_url("https://api-global.morningstar.com/sal-service/v1/fund/portfolio/regionalSector/x/data").is_err());
    assert!(check_url("http://query1.finance.yahoo.com/").is_err());
    assert!(check_url("https://example.com/").is_err());
    assert!(check_url("https://query1.finance.yahoo.com.evil.test/").is_err());
}

#[test]
fn keys_are_added_natively_and_only_for_their_host() {
    let conn = memory_db();
    let url = |u: &str| check_url(u).unwrap();
    // Sin clave guardada, el error dice dónde ponerla.
    assert!(authorize(&conn, url("https://api.indexacapital.com/users/me")).unwrap_err().contains("Ajustes"));
    conn.execute("INSERT INTO meta (key, value) VALUES ('secret:indexa', ' tok ')", []).unwrap();
    // Indexa: va en una cabecera.
    let (u, h) = authorize(&conn, url("https://api.indexacapital.com/users/me")).unwrap();
    assert_eq!(u.query(), None);
    assert_eq!(h, Some(("X-AUTH-TOKEN", "tok".to_owned())));
    // Los demás servidores no reciben nada.
    let (u, h) = authorize(&conn, url("https://data-api.binance.vision/api/v3/klines?symbol=ETHEUR")).unwrap();
    assert_eq!(u.query(), Some("symbol=ETHEUR"));
    assert!(h.is_none());
}

#[test]
fn an_exported_copy_leaves_the_keys_behind() {
    let conn = memory_db();
    conn.execute_batch(
        "INSERT INTO meta (key, value) VALUES ('secret:indexa', 'token-de-indexa-123'), ('secret:otra', 'contraseña-larga-456'), ('cloud:device', 'este-equipo'), ('lastSync', '2026-01-01');",
    )
    .unwrap();
    let file = std::env::temp_dir().join(format!("numo-export-test-{}.db", std::process::id()));
    let _ = fs::remove_file(&file);
    write_shareable_copy(&conn, &file).unwrap();

    let copy = Connection::open(&file).unwrap();
    let keys: Vec<String> = copy.prepare("SELECT key FROM meta ORDER BY key").unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
    assert_eq!(keys, vec!["lastSync"]);
    drop(copy);
    // Ni rastro en el archivo.
    let bytes = fs::read(&file).unwrap();
    let has = |needle: &[u8]| bytes.windows(needle.len()).any(|w| w == needle);
    assert!(!has(b"token-de-indexa-123") && !has("contraseña-larga-456".as_bytes()));
    // Y lo que hay en el equipo sigue igual.
    let left: i64 = conn.query_row("SELECT COUNT(*) FROM meta WHERE key LIKE 'secret:%'", [], |r| r.get(0)).unwrap();
    assert_eq!(left, 2);
    let _ = fs::remove_file(&file);
}

#[test]
fn data_from_the_old_name_is_adopted_once() {
    let base = std::env::temp_dir().join(format!("numo-legacy-test-{}", std::process::id()));
    let _ = fs::remove_dir_all(&base);
    let old_dir = base.join(LEGACY_DIR);
    fs::create_dir_all(&old_dir).unwrap();
    {
        let mut old = open(&old_dir.join(LEGACY_DB)).unwrap();
        migrate(&mut old).unwrap();
        old.execute(NEW_ACCOUNT, ["a1", "Bróker"]).unwrap();
    }
    let new_dir = base.join("app.numo.desktop");
    adopt_legacy_data(&new_dir);
    let count = |dir: &Path| -> i64 { open(&dir.join("numo.db")).unwrap().query_row("SELECT COUNT(*) FROM accounts", [], |r| r.get(0)).unwrap() };
    assert_eq!(count(&new_dir), 1, "la base de datos antigua se copia a la carpeta nueva");
    // Con datos ya aquí no se vuelve a copiar: lo nuevo manda.
    open(&new_dir.join("numo.db")).unwrap().execute("DELETE FROM accounts", []).unwrap();
    adopt_legacy_data(&new_dir);
    assert_eq!(count(&new_dir), 0);
    assert!(old_dir.join(LEGACY_DB).exists(), "la carpeta antigua no se toca");
    // Sin versión anterior no pasa nada.
    adopt_legacy_data(&base.join("otra").join("app.numo.desktop"));
    let _ = fs::remove_dir_all(&base);
}

#[test]
fn a_backup_replaces_the_data_but_keeps_this_devices_keys() {
    let base = std::env::temp_dir().join(format!("numo-restore-test-{}", std::process::id()));
    let _ = fs::remove_dir_all(&base);
    fs::create_dir_all(&base).unwrap();
    let db_path = base.join("numo.db");
    let mut conn = open(&db_path).unwrap();
    migrate(&mut conn).unwrap();
    conn.execute(NEW_ACCOUNT, ["a1", "Antes"]).unwrap();
    let copy = base.join("copia.db");
    conn.execute("VACUUM INTO ?1", [copy.to_string_lossy().as_ref()]).unwrap();
    // La copia viene de otro equipo: lo que era de aquel no debe quedarse.
    {
        let c = Connection::open(&copy).unwrap();
        c.execute("INSERT INTO meta (key, value) VALUES ('cloud:device', 'otro')", []).unwrap();
    }
    // Después de la copia, cambios en este equipo.
    conn.execute(NEW_ACCOUNT, ["a2", "Después"]).unwrap();
    conn.execute("INSERT INTO meta (key, value) VALUES ('secret:indexa', 'tok'), ('cloud:device', 'este')", []).unwrap();

    restore_from(&mut conn, &db_path, &copy, false).unwrap();
    let names: Vec<String> = conn.prepare("SELECT name FROM accounts").unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
    assert_eq!(names, vec!["Antes".to_string()], "quedan los datos de la copia");
    let meta = |k: &str| -> Option<String> { conn.query_row("SELECT value FROM meta WHERE key = ?1", [k], |r| r.get(0)).ok() };
    assert_eq!(meta("secret:indexa").as_deref(), Some("tok"), "la clave de este equipo se conserva");
    assert_eq!(meta("cloud:device").as_deref(), Some("este"), "el identificador de este equipo se conserva");
    let saved = fs::read_dir(base.join("copias")).unwrap().filter_map(|e| e.ok()).any(|e| e.file_name().to_string_lossy().contains("antes-de-restaurar"));
    assert!(saved, "antes de restaurar se guarda una copia de lo que había");
    assert!(!base.join("numo-restaurando.db").exists());

    // Un archivo que no es una copia de Numo no toca nada.
    let junk = base.join("otra.db");
    Connection::open(&junk).unwrap().execute_batch("CREATE TABLE x (y);").unwrap();
    assert!(restore_from(&mut conn, &db_path, &junk, false).is_err());
    assert!(restore_from(&mut conn, &db_path, &db_path, false).is_err(), "la base de datos en uso no se restaura sobre sí misma");
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM accounts", [], |r| r.get(0)).unwrap();
    assert_eq!(count, 1);
    drop(conn);
    let _ = fs::remove_dir_all(&base);
}

#[test]
fn requests_are_spaced_per_server() {
    let first = reserve_slot("query1.finance.yahoo.com");
    let second = reserve_slot("query2.finance.yahoo.com");
    let third = reserve_slot("query1.finance.yahoo.com");
    let other = reserve_slot("api.nasdaq.com");
    assert!(first < Duration::from_millis(50));
    assert!(second > Duration::from_millis(250) && second <= REQUEST_GAP, "los dos servidores de Yahoo comparten turno");
    assert!(third > second);
    assert!(other < Duration::from_millis(50), "otro servidor no espera a Yahoo");
}

#[test]
fn boerse_requests_are_signed_like_its_website() {
    // Valores calculados aparte con la misma receta que usa su web (MD5).
    let url = "https://api.live.deutsche-boerse.com/v1/tradingview/history?symbol=XETR:DE0007164600&resolution=1D&from=1&to=2";
    let [date, trace, security] = boerse_headers(url, "af5a8d16eb5dc49f8a72b26fd9185475c7a", 1_797_541_509);
    assert_eq!(date, ("Client-Date", "2026-12-17T21:05:09Z".to_owned()));
    assert_eq!(trace, ("X-Client-TraceId", "af41f2bd4b3d974260523113bfe9a797".to_owned()));
    assert_eq!(security, ("X-Security", "b5527cfcf4db1baaf3bf0e6d08e05d52".to_owned()));

    let html = r#"<script src="runtime.94cb.js"></script><script src="main.6af399b03258f995.js" type="module"></script>"#;
    assert_eq!(boerse_main_script(html), Some("main.6af399b03258f995.js"));
    assert_eq!(boerse_main_script(r#"<script src="main.../../x.js?">"#), None);
    assert_eq!(boerse_salt_in(r#"production:!0,tracing:{salt:"af5a8d16eb5dc49f8a72b26fd9185475c7a"},x"#), Some("af5a8d16eb5dc49f8a72b26fd9185475c7a"));
    assert_eq!(boerse_salt_in(r#"tracing:{salt:"a\"b"}"#), None);
}

#[test]
fn dates_from_day_numbers() {
    assert_eq!(civil_from_days(0), (1970, 1, 1));
    assert_eq!(civil_from_days(19_782), (2024, 2, 29));
    assert_eq!(civil_from_days(20_781), (2026, 11, 24));
}

#[test]
fn old_copies_thin_out_but_every_year_keeps_one() {
    // Una copia al día durante algo más de tres años.
    let mut dates = Vec::new();
    for year in 2024..=2027 {
        for month in 1..=12 {
            for day in 1..=28 {
                if (year, month) <= (2027, 3) {
                    dates.push(format!("{year}-{month:02}-{day:02}"));
                }
            }
        }
    }
    let keep = kept_dailies(&dates);
    let has = |d: &str| keep.contains(d);
    // Las 14 últimas.
    assert!(has("2027-03-28") && has("2027-03-15") && !has("2027-03-14"));
    // La última de cada uno de los 12 últimos meses.
    assert!(has("2027-02-28") && has("2026-04-28") && !has("2026-03-28") && !has("2026-04-27"));
    // La última de cada año, para siempre.
    assert!(has("2026-12-28") && has("2025-12-28") && has("2024-12-28") && !has("2024-12-27"));
    assert_eq!(keep.len(), 14 + 11 + 2);
}

#[test]
fn a_database_from_a_newer_numo_is_left_alone() {
    let dir = std::env::temp_dir().join(format!("numo-newer-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    {
        let mut conn = open(&dir.join("numo.db")).unwrap();
        migrate(&mut conn).unwrap();
        conn.execute_batch(&format!("PRAGMA user_version = {}", MIGRATIONS.len() + 1)).unwrap();
    }
    let problem = init_db(&dir).err().expect("no se abre");
    assert!(problem.contains("más nueva"), "{problem}");
    assert!(!dir.join("copias").exists(), "ni siquiera se copia");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn every_change_to_a_record_is_logged() {
    let mut conn = memory_db();
    let log = |conn: &Connection| -> Vec<(String, String, String, Option<String>, Option<String>, i64)> {
        conn.prepare("SELECT tbl, id, action, before, after, batch FROM changes ORDER BY seq")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    };
    run_batch(&mut conn, &[stmt(NEW_ACCOUNT, vec![json!("a1"), json!("Bróker")])]).unwrap();
    let upsert = "INSERT INTO accounts (id, name, kind, currency, color, created_at) VALUES (?1, ?2, 'broker', 'EUR', 1, '2024-01-01') ON CONFLICT(id) DO UPDATE SET name = excluded.name";
    // Guardar sin cambiar nada no anota nada; cambiar el nombre, sí, con el antes y el después.
    run_batch(&mut conn, &[stmt(upsert, vec![json!("a1"), json!("Bróker")])]).unwrap();
    run_batch(&mut conn, &[stmt(upsert, vec![json!("a1"), json!("Otro nombre")])]).unwrap();
    let rows = log(&conn);
    assert_eq!(rows.len(), 2);
    assert_eq!((rows[0].0.as_str(), rows[0].2.as_str()), ("accounts", "insert"));
    assert!(rows[0].3.is_none() && rows[0].4.as_deref().unwrap().contains("\"name\":\"Bróker\""));
    assert_eq!(rows[1].2.as_str(), "update");
    assert!(rows[1].3.as_deref().unwrap().contains("Bróker") && rows[1].4.as_deref().unwrap().contains("Otro nombre"));
    assert!(rows[1].5 > rows[0].5, "cada guardado tiene su número");
    // Las columnas salen de la tabla tal como está hoy, incluidas las que añadió una migración.
    assert!(rows[0].4.as_deref().unwrap().contains("\"country\":\"ES\""));

    // Un borrado en cascada también queda: el inmueble se lleva su hipoteca.
    run_batch(
        &mut conn,
        &[
            stmt("INSERT INTO properties (id, name, purchase_date, purchase_price, created_at) VALUES ('p1', 'Piso', '2020-01-01', 100000, '2020-01-01')", vec![]),
            stmt("INSERT INTO mortgages (id, property_id, principal, rate_type, rate_pct, term_months, first_payment_date, created_at) VALUES ('m1', 'p1', 80000, 'fixed', 2, 300, '2020-02-01', '2020-01-01')", vec![]),
        ],
    )
    .unwrap();
    run_batch(&mut conn, &[stmt("DELETE FROM properties WHERE id = 'p1'", vec![])]).unwrap();
    let rows = log(&conn);
    let deleted: Vec<&str> = rows.iter().filter(|r| r.2 == "delete").map(|r| r.0.as_str()).collect();
    assert!(deleted.contains(&"properties") && deleted.contains(&"mortgages"), "{deleted:?}");
    let same_batch = rows.iter().filter(|r| r.2 == "delete").map(|r| r.5).collect::<std::collections::HashSet<_>>();
    assert_eq!(same_batch.len(), 1);

    // Un guardado que falla no deja rastro.
    let before = rows.len();
    assert!(run_batch(&mut conn, &[stmt(NEW_ACCOUNT, vec![json!("a9"), json!("X")]), stmt("INSERT INTO no_existe VALUES (1)", vec![])]).is_err());
    assert_eq!(log(&conn).len(), before);
}

/// Una base de datos en disco con una cuenta, una clave y la carpeta de la nube `root`.
fn device_with_cloud(dir: &Path, root: &Path, account: &str) -> Connection {
    fs::create_dir_all(dir).unwrap();
    let mut conn = open(&dir.join("numo.db")).unwrap();
    migrate(&mut conn).unwrap();
    install_audit(&conn).unwrap();
    run_batch(&mut conn, &[stmt(NEW_ACCOUNT, vec![json!("a1"), json!(account)])]).unwrap();
    conn.execute("INSERT INTO meta (key, value) VALUES ('secret:indexa', 'tok'), ('cloud:dir', ?1)", [root.to_string_lossy().as_ref()]).unwrap();
    conn
}

#[test]
fn the_cloud_copy_follows_every_change_and_travels_without_this_devices_identity() {
    let base = std::env::temp_dir().join(format!("numo-cloud-test-{}", std::process::id()));
    let _ = fs::remove_dir_all(&base);
    let root = base.join("nube").join("numo-app");
    let mut conn = device_with_cloud(&base.join("pc"), &root, "Bróker");
    let db_path = base.join("pc").join("numo.db");
    // Sin la carpeta (la nube sin montar, o movida) no se crea nada: se avisa.
    assert!(cloud_sync(&conn, &db_path, false).unwrap_err().contains("vuelve a elegirla"));
    assert!(!root.exists());
    fs::create_dir_all(&root).unwrap();
    cloud_sync(&conn, &db_path, false).unwrap();

    let copy = root.join(CLOUD_COPIES).join(format!("numo-{}.db", today_utc()));
    let names = |dir: &Path| -> Vec<String> {
        let mut v: Vec<String> = fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        v.sort();
        v
    };
    assert_eq!(names(&root.join(CLOUD_COPIES)).len(), 1, "solo la copia, sin temporales");
    assert!(!base.join("pc").join("copias").join(".para-la-nube.db").exists());
    let meta = |file: &Path, k: &str| -> Option<String> { Connection::open(file).unwrap().query_row("SELECT value FROM meta WHERE key = ?1", [k], |r| r.get(0)).ok() };
    let accounts = |file: &Path| -> i64 { Connection::open(file).unwrap().query_row("SELECT COUNT(*) FROM accounts", [], |r| r.get(0)).unwrap() };
    assert_eq!(accounts(&copy), 1);
    assert_eq!(meta(&copy, "secret:indexa").as_deref(), Some("tok"), "con las claves, para rehacer la app entera");
    assert_eq!((meta(&copy, "cloud:device"), meta(&copy, "cloud:dir")), (None, None), "sin lo que es de este equipo");
    assert!(meta(&db_path, "cloud:device").is_some(), "que aquí sigue en su sitio");
    // La carpeta dice qué equipo la usa y se explica sola.
    let me = device_id(&conn).unwrap();
    assert_eq!(owner(&root).unwrap().unwrap().id, me);
    assert!(fs::read_to_string(root.join("LEEME.txt")).unwrap().contains("Seguir en otro equipo"));

    // Sin cambios no se vuelve a subir; con un cambio, la copia de hoy se renueva.
    let written = fs::metadata(&copy).unwrap().modified().unwrap();
    std::thread::sleep(Duration::from_millis(30));
    cloud_sync(&conn, &db_path, false).unwrap();
    assert_eq!(fs::metadata(&copy).unwrap().modified().unwrap(), written);
    run_batch(&mut conn, &[stmt(NEW_ACCOUNT, vec![json!("a2"), json!("Otra")])]).unwrap();
    cloud_sync(&conn, &db_path, false).unwrap();
    assert_eq!(accounts(&copy), 2);
    assert_eq!(names(&root.join(CLOUD_COPIES)).len(), 1);
    drop(conn);
    let _ = fs::remove_dir_all(&base);
}

#[test]
fn only_the_device_in_use_writes_to_the_cloud_folder() {
    let base = std::env::temp_dir().join(format!("numo-owner-test-{}", std::process::id()));
    let _ = fs::remove_dir_all(&base);
    let root = base.join("nube").join("numo-app");
    fs::create_dir_all(&root).unwrap();
    let copy = root.join(CLOUD_COPIES).join(format!("numo-{}.db", today_utc()));
    let account = |file: &Path| -> String { Connection::open(file).unwrap().query_row("SELECT name FROM accounts", [], |r| r.get(0)).unwrap() };

    // Un equipo recién instalado, sin nada, ni se apunta la carpeta ni sube una copia vacía.
    {
        fs::create_dir_all(base.join("vacio")).unwrap();
        let mut blank = open(&base.join("vacio").join("numo.db")).unwrap();
        migrate(&mut blank).unwrap();
        blank.execute("INSERT INTO meta (key, value) VALUES ('cloud:dir', ?1)", [root.to_string_lossy().as_ref()]).unwrap();
        cloud_sync(&blank, &base.join("vacio").join("numo.db"), true).unwrap();
        assert!(owner(&root).unwrap().is_none() && !copy.exists());
    }

    let new_pc = device_with_cloud(&base.join("nuevo"), &root, "Del PC nuevo");
    cloud_sync(&new_pc, &base.join("nuevo").join("numo.db"), false).unwrap();
    assert_eq!(account(&copy), "Del PC nuevo");

    // El PC antiguo se abre un día: sus datos atrasados no pisan nada y se sabe por qué.
    let old_pc = device_with_cloud(&base.join("antiguo"), &root, "Del PC antiguo");
    let old_path = base.join("antiguo").join("numo.db");
    cloud_sync(&old_pc, &old_path, true).unwrap();
    assert_eq!(account(&copy), "Del PC nuevo");
    assert_eq!(other_owner(&old_pc).map(|o| o.id), Some(device_id(&new_pc).unwrap()));
    assert_eq!(other_owner(&new_pc), None);

    // Si el usuario decide seguir en el antiguo, la copia que había de hoy se aparta, no se pierde.
    take_over(&old_pc, &old_path).unwrap();
    assert_eq!(account(&copy), "Del PC antiguo");
    assert_eq!(other_owner(&old_pc), None);
    let aside = fs::read_dir(root.join(CLOUD_COPIES)).unwrap().filter_map(Result::ok).map(|e| e.path()).find(|p| p.to_string_lossy().contains("del-otro-equipo")).expect("apartada");
    assert_eq!(account(&aside), "Del PC nuevo");
    assert!(backup_class(&aside.file_name().unwrap().to_string_lossy()).is_some(), "y aparece entre las copias que se pueden restaurar");
    // Y ahora es el nuevo el que no escribe.
    cloud_sync(&new_pc, &base.join("nuevo").join("numo.db"), true).unwrap();
    assert_eq!(account(&copy), "Del PC antiguo");

    // Un `equipo.json` a medio sincronizar no se toma por «nadie»: no se escribe.
    fs::write(root.join(MARKER), "{").unwrap();
    assert!(cloud_sync(&old_pc, &old_path, true).is_err());
    drop((new_pc, old_pc));
    let _ = fs::remove_dir_all(&base);
}

#[test]
fn moving_to_one_device_keeps_the_folder_and_drops_the_rest_of_the_sync() {
    let mut conn = Connection::open_in_memory().unwrap();
    for sql in &MIGRATIONS[..9] {
        conn.execute_batch(sql).unwrap();
    }
    conn.execute_batch(
        "PRAGMA user_version = 9;
         INSERT INTO meta (key, value) VALUES ('sync:dir', '/nube/numo-app'), ('sync:device', '{}'), ('sync:last', 'x'), ('secret:sync', 'pw'), ('secret:indexa', 'tok'), ('history:a', 'x'), ('pricemarks:a', '{}'), ('lastSync', 'y');",
    )
    .unwrap();
    migrate(&mut conn).unwrap();
    let keys: Vec<String> = conn.prepare("SELECT key FROM meta ORDER BY key").unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
    assert_eq!(keys, vec!["cloud:dir", "lastSync", "secret:indexa"]);
    assert_eq!(cloud_root(&conn).unwrap(), Path::new("/nube/numo-app"));
    assert_eq!(conn.query_row("SELECT COUNT(*) FROM sqlite_master WHERE name = 'sync_stamps'", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
}

#[test]
fn a_new_device_gets_its_keys_from_the_copy_and_a_broken_database_is_set_aside() {
    let base = std::env::temp_dir().join(format!("numo-recover-test-{}", std::process::id()));
    let _ = fs::remove_dir_all(&base);
    fs::create_dir_all(base.join("copias")).unwrap();
    let db_path = base.join("numo.db");
    // Una copia hecha por este equipo, con su clave y su carpeta de la nube.
    let own = base.join("copias").join("numo-2026-12-01.db");
    {
        let mut conn = open(&base.join("origen.db")).unwrap();
        migrate(&mut conn).unwrap();
        conn.execute(NEW_ACCOUNT, ["a1", "Bróker"]).unwrap();
        conn.execute("INSERT INTO meta (key, value) VALUES ('secret:indexa', 'tok'), ('cloud:device', 'este'), ('cloud:dir', '/nube')", []).unwrap();
        conn.execute("VACUUM INTO ?1", [own.to_string_lossy().as_ref()]).unwrap();
    }
    // Equipo nuevo, sin nada: la clave de la copia se queda; lo que era del otro equipo, no.
    let mut conn = open(&db_path).unwrap();
    migrate(&mut conn).unwrap();
    let elsewhere = base.join("de-la-nube.db");
    fs::copy(&own, &elsewhere).unwrap();
    restore_from(&mut conn, &db_path, &elsewhere, false).unwrap();
    let meta = |conn: &Connection, k: &str| -> Option<String> { conn.query_row("SELECT value FROM meta WHERE key = ?1", [k], |r| r.get(0)).ok() };
    assert_eq!(meta(&conn, "secret:indexa").as_deref(), Some("tok"));
    assert_eq!(meta(&conn, "cloud:device"), None);
    // Tras restaurar, el historial sigue anotando.
    run_batch(&mut conn, &[stmt(NEW_ACCOUNT, vec![json!("a2"), json!("Otra")])]).unwrap();
    assert_eq!(conn.query_row("SELECT COUNT(*) FROM changes", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
    drop(conn);

    // La base de datos deja de abrirse: la app arranca con una vacía en memoria y se restaura desde ahí.
    fs::write(&db_path, vec![0x5au8; 8192]).unwrap();
    for ext in ["db-wal", "db-shm"] {
        let _ = fs::remove_file(db_path.with_extension(ext));
    }
    let mut conn = memory_db();
    restore_from(&mut conn, &db_path, &own, true).unwrap();
    assert_eq!(conn.query_row("SELECT name FROM accounts", [], |r| r.get::<_, String>(0)).unwrap(), "Bróker");
    assert_eq!(meta(&conn, "cloud:dir").as_deref(), Some("/nube"), "es una copia de este mismo equipo: sigue con su carpeta de la nube");
    let aside = fs::read_dir(&base).unwrap().filter_map(Result::ok).any(|e| e.file_name().to_string_lossy().starts_with("numo-no-se-abria-"));
    assert!(aside, "la que no se abría se aparta, no se borra");
    drop(conn);
    let _ = fs::remove_dir_all(&base);
}

#[test]
fn closed_year_reports_only_go_into_their_folder() {
    let root = std::env::temp_dir().join(format!("numo-report-test-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    assert!(write_report(&root, "numo-informe-2025.xlsx", b"x").is_err(), "sin carpeta no se crea nada");
    fs::create_dir_all(&root).unwrap();
    let saved = write_report(&root, "numo-informe-2025.xlsx", b"x").unwrap();
    assert_eq!(saved, root.join(REPORTS).join("numo-informe-2025.xlsx"));
    assert!(write_report(&root, "../fuera.xlsx", b"x").is_err());
    assert!(write_report(&root, "informe.exe", b"x").is_err());
    let _ = fs::remove_dir_all(&root);
}
