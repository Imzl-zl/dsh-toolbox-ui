//! Factor only adjacent, byte-identical prefixes. No path normalization, sorting
//! or cross-response state: every emitted block is independently reversible.

#[derive(Clone, Copy)]
pub enum Format {
    Search,
    SearchColumn,
    SelectString,
    Files,
}

struct Row<'a> {
    prefix: &'a str,
    marker: &'a str,
    tail: &'a str,
}

fn reserved(line: &str) -> bool {
    line == "@file"
        || line == "@dir"
        || line == "@end"
        || line.starts_with("@file ")
        || line.starts_with("@dir ")
        || line.starts_with("@end")
}

fn after_drive(path: &str) -> &str {
    match path.as_bytes() {
        [b'a'..=b'z' | b'A'..=b'Z', b':', b'/' | b'\\', ..] => &path[2..],
        _ => path,
    }
}

fn valid_path(path: &str) -> bool {
    !path.is_empty()
        && path.trim() == path
        && !path.ends_with(['/', '\\'])
        && !path.contains(['"', '\t'])
}

fn search_row(body: &str) -> Option<(&str, &str)> {
    let bytes = body.as_bytes();
    let mut found = None;
    for (index, byte) in bytes.iter().enumerate() {
        if *byte != b':' {
            continue;
        }
        if index == 1
            && bytes[0].is_ascii_alphabetic()
            && matches!(bytes.get(2), Some(b'/' | b'\\'))
        {
            continue;
        }
        let prefix = &body[..index];
        if !valid_path(prefix) || reserved(prefix) {
            continue;
        }
        let tail = &body[index + 1..];
        let Some((number, _)) = tail.split_once(':') else {
            continue;
        };
        if number.is_empty() || !number.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        if found.is_some() {
            return None;
        }
        found = Some((prefix, tail));
    }
    found
}

fn search_row_column(body: &str) -> Option<(&str, &str)> {
    let bytes = body.as_bytes();
    let mut found = None;
    for (index, byte) in bytes.iter().enumerate() {
        if *byte != b':' {
            continue;
        }
        if index == 1
            && bytes[0].is_ascii_alphabetic()
            && matches!(bytes.get(2), Some(b'/' | b'\\'))
        {
            continue;
        }
        let prefix = &body[..index];
        if !valid_path(prefix) || reserved(prefix) {
            continue;
        }
        let tail = &body[index + 1..];
        let Some((line, after_line)) = tail.split_once(':') else {
            continue;
        };
        let Some((column, _)) = after_line.split_once(':') else {
            continue;
        };
        if line.is_empty()
            || column.is_empty()
            || !line.bytes().all(|b| b.is_ascii_digit())
            || !column.bytes().all(|b| b.is_ascii_digit())
        {
            continue;
        }
        if found.is_some() {
            return None;
        }
        found = Some((prefix, tail));
    }
    found
}

impl Format {
    fn parse(self, line: &str) -> Option<Row<'_>> {
        if line.contains(['\r', '\n']) || reserved(line) {
            return None;
        }
        if line.is_empty() {
            return Some(Row {
                prefix: "",
                marker: "",
                tail: "",
            });
        }
        match self {
            Self::Files => {
                if !valid_path(line) || after_drive(line).contains(':') {
                    return None;
                }
                let cut = line.rfind(['/', '\\']).map_or(0, |i| i + 1);
                let (prefix, tail) = line.split_at(cut);
                if reserved(tail) {
                    return None;
                }
                Some(Row {
                    prefix,
                    marker: "",
                    tail,
                })
            }
            Self::Search | Self::SearchColumn | Self::SelectString => {
                let (marker, body) = if matches!(self, Self::SelectString) {
                    // Select-String's hit/context markers must stay on each row.
                    if !(line.starts_with("> ") || line.starts_with("  ")) {
                        return None;
                    }
                    line.split_at(2)
                } else {
                    ("", line)
                };
                let (prefix, tail) = if matches!(self, Self::SearchColumn) {
                    search_row_column(body)?
                } else {
                    search_row(body)?
                };
                Some(Row {
                    prefix,
                    marker,
                    tail,
                })
            }
        }
    }

    pub fn compact(self, input: &str) -> Option<String> {
        if input
            .bytes()
            .any(|v| v.is_ascii_control() && !matches!(v, b'\t' | b'\r' | b'\n'))
        {
            return None;
        }
        let (tag, header) = match self {
            Self::Files => (
                "@dir ",
                "[paths: @dir sets the directory prefix until @end. Order unchanged.]",
            ),
            Self::Search | Self::SearchColumn | Self::SelectString => (
                "@file ",
                "[search: @file sets the path until @end. Line numbers and text unchanged.]",
            ),
        };
        let eol = if input.contains("\r\n") { "\r\n" } else { "\n" };
        let parse_format = if matches!(self, Self::SelectString) {
            let mut marked = false;
            let mut hit = false;
            let mut plain = false;
            for raw in input.split_inclusive('\n') {
                let line = raw.strip_suffix(eol).unwrap_or(raw);
                if line.is_empty() {
                    continue;
                }
                if line.starts_with("> ") || line.starts_with("  ") {
                    marked = true;
                    hit |= line.starts_with("> ");
                } else {
                    plain = true;
                }
            }
            if marked && plain {
                return None;
            }
            if marked && hit { Self::SelectString } else { Self::Search }
        } else {
            self
        };
        let mut output = String::with_capacity(input.len());
        output.push_str(header);
        output.push_str(eol);
        let mut cursor = 0;
        let mut rows = input
            .split_inclusive('\n')
            .map(|raw| {
                let line = raw.strip_suffix(eol).unwrap_or(raw);
                parse_format.parse(line).map(|row| (raw, row))
            })
            .peekable();

        while let Some(item) = rows.next() {
            let (raw, first) = item?;
            let input_start = cursor;
            cursor += raw.len();
            if first.prefix.is_empty()
                || !matches!(rows.peek(), Some(Some((_, r))) if r.prefix == first.prefix)
            {
                output.push_str(raw);
                continue;
            }
            let output_start = output.len();
            output.push_str(tag);
            output.push_str(first.prefix);
            output.push_str(eol);
            let mut row = first;
            loop {
                output.push_str(row.marker);
                output.push_str(row.tail);
                output.push_str(eol);
                let Some(Some((raw, next))) =
                    rows.next_if(|item| matches!(item, Some((_, r)) if r.prefix == row.prefix))
                else {
                    break;
                };
                cursor += raw.len();
                row = next;
            }
            output.push_str("@end");
            let original = &input[input_start..cursor];
            if original.ends_with(eol) {
                output.push_str(eol);
            }
            if output.len() - output_start >= original.len() {
                output.truncate(output_start);
                output.push_str(original);
            }
        }
        Some(output)
    }
}
