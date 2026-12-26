use serde_json::{Map, Value};

const MIN_TABLE_ROWS: usize = 3;
const MIN_TABLE_COLS: usize = 2;

#[derive(Debug, Default)]
pub struct ToonStats {
    pub tables_encoded: usize,
    pub total_table_rows: usize,
    pub total_table_cols: usize,
}

fn is_safe_unquoted_key(key: &str) -> bool {
    if key.is_empty() {
        return false;
    }
    key.chars().all(|ch| {
        !ch.is_control()
            && !ch.is_whitespace()
            && !matches!(ch, ',' | ':' | '"' | '\\' | '[' | ']' | '{' | '}')
    })
}

fn encode_key(key: &str, out: &mut String) {
    if is_safe_unquoted_key(key) {
        out.push_str(key);
    } else if let Ok(quoted) = serde_json::to_string(key) {
        out.push_str(&quoted);
    }
}

fn looks_like_json_number(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.is_empty() {
        return false;
    }
    let mut i = 0usize;
    if bytes[i] == b'-' {
        i += 1;
        if i >= bytes.len() {
            return false;
        }
    }
    if bytes[i] == b'0' {
        i += 1;
    } else if bytes[i].is_ascii_digit() {
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
    } else {
        return false;
    }
    if i < bytes.len() && bytes[i] == b'.' {
        i += 1;
        let frac_start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i == frac_start {
            return false;
        }
    }
    if i < bytes.len() && (bytes[i] == b'e' || bytes[i] == b'E') {
        i += 1;
        if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
            i += 1;
        }
        let exp_start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i == exp_start {
            return false;
        }
    }
    i == bytes.len()
}

fn is_safe_unquoted_value_str(s: &str) -> bool {
    if s.is_empty() {
        return false;
    }
    if s.chars().next().is_some_and(|ch| ch.is_whitespace())
        || s.chars().next_back().is_some_and(|ch| ch.is_whitespace())
    {
        return false;
    }
    if matches!(s, "null" | "true" | "false") {
        return false;
    }
    if looks_like_json_number(s) {
        return false;
    }
    s.chars().all(|ch| {
        !ch.is_control() && !matches!(ch, ',' | '"' | '\\' | '[' | ']' | '{' | '}')
    })
}

fn encode_cell_value(val: &Value, out: &mut String) {
    match val {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => out.push_str(&n.to_string()),
        Value::String(s) => {
            if is_safe_unquoted_value_str(s) {
                out.push_str(s);
            } else if let Ok(quoted) = serde_json::to_string(s) {
                out.push_str(&quoted);
            }
        }
        Value::Array(_) | Value::Object(_) => {
            if let Ok(compact) = serde_json::to_string(val) {
                out.push_str(&compact);
            }
        }
    }
}

fn uniform_object_columns(items: &[Value]) -> Option<Vec<String>> {
    if items.len() < MIN_TABLE_ROWS {
        return None;
    }
    let first = items[0].as_object()?;
    if first.len() < MIN_TABLE_COLS {
        return None;
    }
    let cols: Vec<String> = first.keys().cloned().collect();
    for item in &items[1..] {
        let obj = item.as_object()?;
        if obj.len() != cols.len() {
            return None;
        }
        for col in &cols {
            if !obj.contains_key(col) {
                return None;
            }
        }
    }
    Some(cols)
}

fn push_indent(depth: usize, out: &mut String) {
    for _ in 0..depth {
        out.push_str("  ");
    }
}

fn encode_table_rows(
    items: &[Value],
    cols: &[String],
    row_depth: usize,
    out: &mut String,
    stats: &mut ToonStats,
) {
    stats.tables_encoded += 1;
    stats.total_table_rows += items.len();
    stats.total_table_cols += cols.len();
    for item in items {
        let obj = item.as_object().expect("verified uniform object");
        push_indent(row_depth, out);
        for (idx, col) in cols.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            encode_cell_value(&obj[col], out);
        }
        out.push('\n');
    }
}

fn encode_table_header(cols: &[String], len: usize, out: &mut String) {
    out.push('[');
    out.push_str(&len.to_string());
    out.push_str("]{");
    for (idx, col) in cols.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        encode_key(col, out);
    }
    out.push_str("}:\n");
}

fn contains_uniform_table(value: &Value) -> bool {
    match value {
        Value::Array(items) => {
            if uniform_object_columns(items).is_some() {
                return true;
            }
            items.iter().any(contains_uniform_table)
        }
        Value::Object(map) => map.values().any(contains_uniform_table),
        _ => false,
    }
}

fn encode_object_entries(
    map: &Map<String, Value>,
    depth: usize,
    out: &mut String,
    stats: &mut ToonStats,
) {
    for (key, val) in map {
        push_indent(depth, out);
        match val {
            Value::Array(items) => {
                if let Some(cols) = uniform_object_columns(items) {
                    encode_key(key, out);
                    encode_table_header(&cols, items.len(), out);
                    encode_table_rows(items, &cols, depth + 1, out, stats);
                } else {
                    encode_key(key, out);
                    out.push_str(": ");
                    encode_cell_value(val, out);
                    out.push('\n');
                }
            }
            Value::Object(child) if !child.is_empty() && contains_uniform_table(val) => {
                encode_key(key, out);
                out.push_str(":\n");
                encode_object_entries(child, depth + 1, out, stats);
            }
            _ => {
                encode_key(key, out);
                out.push_str(": ");
                encode_cell_value(val, out);
                out.push('\n');
            }
        }
    }
}

pub fn encode_toon(value: &Value) -> Option<(String, ToonStats)> {
    let mut out = String::new();
    let mut stats = ToonStats::default();
    match value {
        Value::Array(items) => {
            let cols = uniform_object_columns(items)?;
            encode_table_header(&cols, items.len(), &mut out);
            encode_table_rows(items, &cols, 1, &mut out, &mut stats);
        }
        Value::Object(map) => {
            if map.is_empty() || !contains_uniform_table(value) {
                return None;
            }
            encode_object_entries(map, 0, &mut out, &mut stats);
        }
        _ => return None,
    }
    if stats.tables_encoded == 0 {
        return None;
    }
    Some((out, stats))
}

#[cfg(test)]
pub fn decode_toon(input: &str) -> Result<Value, String> {
    use serde_json::Number;
    fn scan_json_string(s: &str) -> Result<(String, &str), String> {
        if !s.starts_with('"') {
            return Err(format!("expected quoted string at: {s}"));
        }
        let bytes = s.as_bytes();
        let mut idx = 1usize;
        while idx < bytes.len() {
            match bytes[idx] {
                b'\\' => idx += 2,
                b'"' => {
                    let end = idx + 1;
                    let parsed: String =
                        serde_json::from_str(&s[..end]).map_err(|e| format!("bad json string: {e}"))?;
                    return Ok((parsed, &s[end..]));
                }
                _ => idx += 1,
            }
        }
        Err("unterminated json string".to_string())
    }

    fn scan_balanced_json(s: &str) -> Result<(Value, &str), String> {
        let bytes = s.as_bytes();
        let mut depth = 0usize;
        let mut in_str = false;
        let mut idx = 0usize;
        while idx < bytes.len() {
            let b = bytes[idx];
            if in_str {
                if b == b'\\' {
                    idx += 2;
                    continue;
                }
                if b == b'"' {
                    in_str = false;
                }
                idx += 1;
                continue;
            }
            match b {
                b'"' => in_str = true,
                b'{' | b'[' => depth += 1,
                b'}' | b']' => {
                    depth = depth.saturating_sub(1);
                    if depth == 0 {
                        let end = idx + 1;
                        let val: Value =
                            serde_json::from_str(&s[..end]).map_err(|e| format!("bad inline json: {e}"))?;
                        return Ok((val, &s[end..]));
                    }
                }
                _ => {}
            }
            idx += 1;
        }
        Err("unterminated balanced json".to_string())
    }

    fn parse_cell(raw: &str) -> Result<Value, String> {
        if raw == "null" {
            return Ok(Value::Null);
        }
        if raw == "true" {
            return Ok(Value::Bool(true));
        }
        if raw == "false" {
            return Ok(Value::Bool(false));
        }
        if raw.starts_with('"') {
            let (s, rest) = scan_json_string(raw)?;
            if !rest.is_empty() {
                return Err(format!("trailing bytes after quoted cell: {rest}"));
            }
            return Ok(Value::String(s));
        }
        if raw.starts_with('{') || raw.starts_with('[') {
            let val: Value = serde_json::from_str(raw).map_err(|e| format!("bad json cell: {e}"))?;
            return Ok(val);
        }
        if let Ok(num) = serde_json::from_str::<Number>(raw) {
            return Ok(Value::Number(num));
        }
        Ok(Value::String(raw.to_string()))
    }

    fn parse_cols(raw: &str) -> Result<Vec<String>, String> {
        let mut cols = Vec::new();
        let mut rest = raw;
        while !rest.is_empty() {
            if rest.starts_with('"') {
                let (col, after) = scan_json_string(rest)?;
                cols.push(col);
                rest = after.strip_prefix(',').unwrap_or(after);
            } else if let Some((col, after)) = rest.split_once(',') {
                cols.push(col.to_string());
                rest = after;
            } else {
                cols.push(rest.to_string());
                break;
            }
        }
        Ok(cols)
    }

    fn parse_table_header(spec: &str) -> Result<(usize, Vec<String>), String> {
        let rest = spec.strip_prefix('[').ok_or("missing '['")?;
        let (len_s, after_len) = rest.split_once("]{").ok_or("missing ']{'")?;
        let count = len_s.parse::<usize>().map_err(|e| format!("bad row count: {e}"))?;
        let cols_raw = after_len.strip_suffix("}:").ok_or("missing '}:'")?;
        let cols = parse_cols(cols_raw)?;
        Ok((count, cols))
    }

    fn parse_row(line: &str, expected_cols: usize) -> Result<Vec<Value>, String> {
        let mut values = Vec::with_capacity(expected_cols);
        let mut rest = line;
        loop {
            let (val, after) = if rest.starts_with('"') {
                let (s, tail) = scan_json_string(rest)?;
                (Value::String(s), tail)
            } else if rest.starts_with('{') || rest.starts_with('[') {
                scan_balanced_json(rest)?
            } else if let Some(comma) = rest.find(',') {
                (parse_cell(&rest[..comma])?, &rest[comma..])
            } else {
                (parse_cell(rest)?, "")
            };
            values.push(val);
            if after.is_empty() {
                break;
            }
            rest = after
                .strip_prefix(',')
                .ok_or_else(|| format!("expected comma at: {after}"))?;
        }
        if values.len() != expected_cols {
            return Err(format!(
                "column count mismatch: expected {expected_cols}, got {}",
                values.len()
            ));
        }
        Ok(values)
    }

    fn parse_table_rows(
        lines: &[&str],
        cursor: &mut usize,
        depth: usize,
        count: usize,
        cols: &[String],
    ) -> Result<Value, String> {
        let prefix = "  ".repeat(depth);
        let mut arr = Vec::with_capacity(count);
        for _ in 0..count {
            let line = *lines.get(*cursor).ok_or("unexpected EOF in table")?;
            let body = line
                .strip_prefix(&prefix)
                .ok_or_else(|| format!("bad indent in table row: {line}"))?;
            *cursor += 1;
            let cells = parse_row(body, cols.len())?;
            let mut obj = Map::with_capacity(cols.len());
            for (col, val) in cols.iter().zip(cells.into_iter()) {
                obj.insert(col.clone(), val);
            }
            arr.push(Value::Object(obj));
        }
        Ok(Value::Array(arr))
    }

    fn parse_object(lines: &[&str], cursor: &mut usize, depth: usize) -> Result<Value, String> {
        let prefix = "  ".repeat(depth);
        let mut map = Map::new();
        while *cursor < lines.len() {
            let line = lines[*cursor];
            if line.is_empty() {
                *cursor += 1;
                continue;
            }
            let Some(body) = line.strip_prefix(&prefix) else {
                break;
            };
            if body.starts_with("  ") {
                return Err(format!("unexpected extra indent at line {}: {line}", *cursor + 1));
            }
            *cursor += 1;
            let (key, rest) = if body.starts_with('"') {
                scan_json_string(body)?
            } else {
                let end = body
                    .find(|c| c == ':' || c == '[')
                    .ok_or_else(|| format!("missing key delimiter: {body}"))?;
                (body[..end].to_string(), &body[end..])
            };
            if rest.starts_with('[') {
                let (count, cols) = parse_table_header(rest)?;
                let arr = parse_table_rows(lines, cursor, depth + 1, count, &cols)?;
                map.insert(key, arr);
            } else if rest == ":" {
                let child = parse_object(lines, cursor, depth + 1)?;
                map.insert(key, child);
            } else if let Some(val_str) = rest.strip_prefix(": ") {
                map.insert(key, parse_cell(val_str)?);
            } else {
                return Err(format!("malformed object line: {body}"));
            }
        }
        Ok(Value::Object(map))
    }

    let lines: Vec<&str> = input.lines().collect();
    if lines.is_empty() {
        return Err("empty toon input".to_string());
    }
    let mut cursor = 0usize;
    if lines[0].starts_with('[') {
        let (count, cols) = parse_table_header(lines[0])?;
        cursor = 1;
        let val = parse_table_rows(&lines, &mut cursor, 1, count, &cols)?;
        if cursor != lines.len() {
            return Err("trailing lines after top-level table".to_string());
        }
        Ok(val)
    } else {
        parse_object(&lines, &mut cursor, 0)
    }
}

#[cfg(test)]
mod tests {
    use super::{decode_toon, encode_toon};
    use serde_json::{Value, json};

    #[test]
    fn preserves_arbitrary_precision_integers_and_quotes_overflow_exponent_strings() {
        let raw = r#"[
            {"id":18446744073709551616,"exp":"1e400","note":"a"},
            {"id":18446744073709551617,"exp":"-1e500","note":"b"},
            {"id":18446744073709551618,"exp":"42","note":"c"}
        ]"#;
        let original: Value = serde_json::from_str(raw).unwrap();
        let (encoded, _) = encode_toon(&original).expect("encode");
        assert!(encoded.contains("18446744073709551616"));
        assert!(encoded.contains("18446744073709551617"));
        assert!(encoded.contains("18446744073709551618"));
        assert!(encoded.contains("\"1e400\""));
        assert!(encoded.contains("\"-1e500\""));
        let decoded = decode_toon(&encoded).expect("decode");
        assert_eq!(decoded, original);
    }

    #[test]
    fn roundtrips_complex_edge_cases_with_exact_semantic_equality() {
        let original = json!({
            "total": 4,
            "cursor": "2026-12-24T12:00:00Z",
            "weird:key": "hello:world",
            "emptyObj": {},
            "tags": ["a", "b"],
            "data": {
                "items": [
                    {
                        "id": 9007199254740993_i64,
                        "title": "Fix, \"quote\" & newline\nline2\tindent\\slash",
                        "url": "https://github.com/org/repo/pull/1",
                        "numStr": "42",
                        "negZeroStr": "-0",
                        "boolStr": "true",
                        "nullStr": "null",
                        "padded": "  spaced  ",
                        "empty": "",
                        "score": 3.14159,
                        "active": true,
                        "meta": null,
                        "nested": { "k": [1, "a,b", true], "zh": "中文🚀" }
                    },
                    {
                        "id": -9007199254740993_i64,
                        "title": "普通中文标题 🎉",
                        "url": "https://example.com/2",
                        "numStr": "1e5",
                        "negZeroStr": "0",
                        "boolStr": "false",
                        "nullStr": "ok",
                        "padded": "x",
                        "empty": "non-empty",
                        "score": 0.0,
                        "active": false,
                        "meta": null,
                        "nested": { "k": [], "zh": "测试" }
                    },
                    {
                        "id": 0,
                        "title": "[brackets] and {braces}",
                        "url": "https://example.com/3",
                        "numStr": "-3.5",
                        "negZeroStr": "123",
                        "boolStr": "yes",
                        "nullStr": "none",
                        "padded": " ",
                        "empty": "",
                        "score": -42.5,
                        "active": true,
                        "meta": null,
                        "nested": { "k": [null], "zh": "Привет" }
                    }
                ]
            }
        });
        let (encoded, stats) = encode_toon(&original).expect("should encode uniform table");
        assert_eq!(stats.tables_encoded, 1);
        assert_eq!(stats.total_table_rows, 3);
        let decoded = decode_toon(&encoded).expect("should decode cleanly");
        assert_eq!(decoded, original);
    }

    #[test]
    fn roundtrips_top_level_array_with_special_column_names() {
        let original = json!([
            { "col,a": 1, "col b": "x", "normal": true },
            { "col,a": 2, "col b": "y,z", "normal": false },
            { "col,a": 3, "col b": "line1\nline2", "normal": null }
        ]);
        let (encoded, _) = encode_toon(&original).expect("encode");
        let decoded = decode_toon(&encoded).expect("decode");
        assert_eq!(decoded, original);
    }

    #[test]
    fn refuses_heterogeneous_or_small_arrays() {
        let hetero = json!([
            { "a": 1, "b": 2 },
            { "a": 1, "c": 3 },
            { "a": 1, "b": 4 }
        ]);
        assert!(encode_toon(&hetero).is_none());

        let tiny = json!([
            { "a": 1, "b": 2 },
            { "a": 3, "b": 4 }
        ]);
        assert!(encode_toon(&tiny).is_none());

        let plain: Value = json!({ "status": "ok", "count": 5 });
        assert!(encode_toon(&plain).is_none());
    }
}
