//! Factor only adjacent, byte-identical prefixes. No path normalization, sorting
//! or cross-response state: every emitted block is independently reversible.

use std::collections::HashMap;

const MAX_PREFIX_CANDIDATES: usize = 64;

#[derive(Clone, Copy)]
pub enum Format {
    Search,
    SearchColumn,
    SelectString,
    Files,
}

#[derive(Default)]
struct Row<'a> {
    path: &'a str,
    prefix: &'a str,
    marker: &'a str,
    tail: &'a str,
}

struct ParsedRow<'a> {
    raw: &'a str,
    payload: &'a str,
    has_eol: bool,
    row: Row<'a>,
}

#[derive(Clone, Copy)]
enum BlockKind<'a> {
    Raw,
    Legacy,
    Ancestor(&'a str),
}

#[derive(Clone, Copy)]
struct Choice<'a> {
    start: usize,
    kind: BlockKind<'a>,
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
        && !after_drive(path).contains(':')
}

fn path_colon_valid(body: &str, index: usize, invalid_path: bool, leading_whitespace: bool) -> bool {
    if index == 0 || invalid_path || leading_whitespace {
        return false;
    }
    let prefix = &body[..index];
    let last = prefix.chars().next_back().unwrap();
    !last.is_whitespace() && !matches!(last, '/' | '\\') && !reserved(prefix)
}

fn digits_between(
    body: &str,
    start: usize,
    end: usize,
    account: &mut impl FnMut(usize),
) -> bool {
    account(end.saturating_sub(start));
    end > start && body.as_bytes()[start..end].iter().all(u8::is_ascii_digit)
}

fn scan_search_row<'a>(
    body: &'a str,
    columns: bool,
    mut account: impl FnMut(usize),
) -> Option<(&'a str, &'a str)> {
    let bytes = body.as_bytes();
    let leading_whitespace = body.chars().next().is_some_and(char::is_whitespace);
    let mut invalid_path = false;
    let mut pending_path: Option<usize> = None;
    let mut pending_column: Option<(usize, usize)> = None;
    let mut found: Option<usize> = None;

    for (index, byte) in bytes.iter().enumerate() {
        account(1);
        if *byte != b':' {
            if matches!(*byte, b'"' | b'\t') {
                invalid_path = true;
            }
            continue;
        }

        if columns {
            if let Some((path_colon, column_start)) = pending_column.take() {
                if digits_between(body, column_start, index, &mut account) {
                    if found.replace(path_colon).is_some() {
                        return None;
                    }
                }
            }
        }

        if let Some(path_colon) = pending_path.take() {
            if digits_between(body, path_colon + 1, index, &mut account) {
                if columns {
                    pending_column = Some((path_colon, index + 1));
                } else if found.replace(path_colon).is_some() {
                    return None;
                }
            }
        }

        if index == 1
            && bytes[0].is_ascii_alphabetic()
            && matches!(bytes.get(2), Some(b'/' | b'\\'))
        {
            continue;
        }

        if path_colon_valid(body, index, invalid_path, leading_whitespace) {
            pending_path = Some(index);
        }
    }

    found.map(|colon| (&body[..colon], &body[colon + 1..]))
}

fn search_row(body: &str) -> Option<(&str, &str)> {
    scan_search_row(body, false, |_| {})
}

fn search_row_column(body: &str) -> Option<(&str, &str)> {
    scan_search_row(body, true, |_| {})
}

impl Format {
    fn header(self) -> &'static str {
        match self {
            Self::Files => "[paths: @dir prefix; @end resets; order unchanged]",
            Self::Search | Self::SearchColumn | Self::SelectString => {
                "[search: @file path:line; @dir prefix+suffix; @end resets]"
            }
        }
    }

    fn parse(self, line: &str) -> Option<Row<'_>> {
        if line.contains(['\r', '\n']) || reserved(line) {
            return None;
        }
        if line.is_empty() {
            return Some(Row::default());
        }
        // Git grep emits a text notice for a matching binary. Like a blank line,
        // it breaks both prefix runs and is copied verbatim, including its EOL.
        if matches!(self, Self::Search | Self::SearchColumn)
            && let Some(path) = line.strip_prefix("Binary file ").and_then(|s| s.strip_suffix(" matches"))
        {
            return valid_path(path).then(Row::default);
        }
        match self {
            Self::Files => {
                if !valid_path(line) {
                    return None;
                }
                let cut = line.rfind(['/', '\\']).map_or(0, |i| i + 1);
                let (prefix, tail) = line.split_at(cut);
                if reserved(tail) {
                    return None;
                }
                Some(Row {
                    path: line,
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
                    path: prefix,
                    prefix,
                    marker,
                    tail,
                })
            }
        }
    }

    fn encoded_tail_is_safe(self, row: &Row<'_>, prefix_len: usize) -> bool {
        if prefix_len >= row.path.len() || !row.path.is_char_boundary(prefix_len) {
            return false;
        }
        if !row.marker.is_empty() {
            return true;
        }
        let remainder = &row.path[prefix_len..];
        !remainder.is_empty()
            && !reserved(remainder)
            && !(matches!(self, Self::Search | Self::SearchColumn)
                && (remainder.starts_with("  ") || remainder.starts_with("> ")))
    }

    fn block_length(
        self,
        prefix_len: usize,
        start: usize,
        end: usize,
        rows: &[ParsedRow<'_>],
        payload_sums: &[usize],
        eol_len: usize,
        legacy: bool,
    ) -> usize {
        let count = end - start + 1;
        let payload = payload_sums[end + 1] - payload_sums[start];
        let tag_len = if matches!(self, Self::Files) || !legacy {
            "@dir ".len()
        } else {
            "@file ".len()
        };
        let header = tag_len + prefix_len + eol_len;
        let removed = if legacy && !matches!(self, Self::Files) {
            prefix_len.saturating_add(1)
        } else {
            prefix_len
        };
        let body = payload
            .saturating_sub(count.saturating_mul(removed))
            .saturating_add(count.saturating_mul(eol_len));
        let trailing = if rows[end].has_eol { eol_len } else { 0 };
        header
            .saturating_add(body)
            .saturating_add("@end".len())
            .saturating_add(trailing)
    }

    pub fn compact(self, input: &str) -> Option<String> {
        if input
            .bytes()
            .any(|v| v.is_ascii_control() && !matches!(v, b'\t' | b'\r' | b'\n'))
        {
            return None;
        }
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
        let header = parse_format.header();
        let eol_len = eol.len();
        let mut rows = Vec::new();
        let mut payload_sums = vec![0usize];
        for raw in input.split_inclusive('\n') {
            let payload = raw.strip_suffix(eol).unwrap_or(raw);
            let row = parse_format.parse(payload)?;
            rows.push(ParsedRow {
                raw,
                payload,
                has_eol: raw.len() != payload.len(),
                row,
            });
            let next = payload_sums
                .last()
                .copied()
                .unwrap_or(0)
                .saturating_add(payload.len());
            payload_sums.push(next);
        }

        let mut output = String::with_capacity(input.len());
        output.push_str(header);
        output.push_str(eol);

        if rows.is_empty() {
            return Some(output);
        }

        // Partition the response with a linear DP. A block candidate is only
        // opened for an ancestor of the current row, so the state stays bounded
        // by path depth and never enumerates all sub-intervals.
        let mut dp = vec![usize::MAX; rows.len() + 1];
        let mut choices: Vec<Option<Choice<'_>>> = vec![None; rows.len() + 1];
        dp[0] = 0;
        let mut previous_ancestors: HashMap<&str, (usize, bool)> = HashMap::new();
        let mut exact_start = 0usize;
        let mut previous_prefix = "";

        for index in 0..rows.len() {
            let row = &rows[index];
            let raw_length = row.payload.len() + if row.has_eol { eol_len } else { 0 };
            let mut best = dp[index].saturating_add(raw_length);
            let mut choice = Choice {
                start: index,
                kind: BlockKind::Raw,
            };

            if index > 0 && row.row.prefix == previous_prefix {
                // exact_start already points at the start of this prefix run.
            } else {
                exact_start = index;
            }
            if !row.row.prefix.is_empty() && exact_start < index {
                let cost = dp[exact_start].saturating_add(parse_format.block_length(
                    row.row.prefix.len(),
                    exact_start,
                    index,
                    &rows,
                    &payload_sums,
                    eol_len,
                    true,
                ));
                if cost < best {
                    best = cost;
                    choice = Choice {
                        start: exact_start,
                        kind: BlockKind::Legacy,
                    };
                }
            }
            previous_prefix = row.row.prefix;

            let prefixes = path_prefixes(row.row.path);
            let mut current_ancestors =
                HashMap::with_capacity(prefixes.len());
            for prefix in prefixes {
                let safe = parse_format.encoded_tail_is_safe(&row.row, prefix.len());
                let start = if safe {
                    previous_ancestors
                        .get(prefix)
                        .filter(|(_, previous_safe)| *previous_safe)
                        .map_or(index, |(start, _)| *start)
                } else {
                    index
                };
                current_ancestors.insert(prefix, (start, safe));
                if safe && start < index {
                    let cost = dp[start].saturating_add(parse_format.block_length(
                        prefix.len(),
                        start,
                        index,
                        &rows,
                        &payload_sums,
                        eol_len,
                        false,
                    ));
                    if cost < best {
                        best = cost;
                        choice = Choice {
                            start,
                            kind: BlockKind::Ancestor(prefix),
                        };
                    }
                }
            }
            previous_ancestors = current_ancestors;
            dp[index + 1] = best;
            choices[index + 1] = Some(choice);
        }

        let mut blocks = Vec::new();
        let mut end = rows.len();
        while end > 0 {
            let choice = choices[end]?;
            blocks.push((choice.start, end, choice.kind));
            end = choice.start;
        }
        blocks.reverse();

        for (start, end, kind) in blocks {
            if matches!(kind, BlockKind::Raw) {
                output.push_str(rows[start].raw);
                continue;
            }
            let (prefix, legacy) = match kind {
                BlockKind::Legacy => (rows[start].row.prefix, true),
                BlockKind::Ancestor(prefix) => (prefix, false),
                BlockKind::Raw => unreachable!(),
            };
            output.push_str(if legacy && !matches!(parse_format, Format::Files) {
                "@file "
            } else {
                "@dir "
            });
            output.push_str(prefix);
            output.push_str(eol);
            for row in &rows[start..end] {
                output.push_str(row.row.marker);
                if matches!(parse_format, Format::Files) {
                    output.push_str(&row.row.path[prefix.len()..]);
                } else if legacy {
                    output.push_str(row.row.tail);
                } else {
                    output.push_str(&row.row.path[prefix.len()..]);
                    output.push(':');
                    output.push_str(row.row.tail);
                }
                output.push_str(eol);
            }
            output.push_str("@end");
            if rows[end - 1].has_eol {
                output.push_str(eol);
            }
        }
        Some(output)
    }
}

fn path_prefixes(path: &str) -> Vec<&str> {
    let mut prefixes = Vec::new();
    for (index, byte) in path.bytes().enumerate() {
        if matches!(byte, b'/' | b'\\') {
            prefixes.push(&path[..=index]);
        }
    }
    if prefixes.len() <= MAX_PREFIX_CANDIDATES {
        return prefixes;
    }
    let half = MAX_PREFIX_CANDIDATES / 2;
    let mut limited = Vec::with_capacity(MAX_PREFIX_CANDIDATES);
    limited.extend_from_slice(&prefixes[..half]);
    limited.extend_from_slice(&prefixes[prefixes.len() - half..]);
    limited
}

#[cfg(test)]
mod tests {
    use super::{scan_search_row, search_row, search_row_column, Format};

    #[test]
    fn search_and_column_parsing_share_single_pass_semantics() {
        assert_eq!(
            search_row(r"C:\repo\a.ts:12:body"),
            Some((r"C:\repo\a.ts", "12:body"))
        );
        assert_eq!(
            search_row_column(r"C:\repo\a.ts:12:7:body"),
            Some((r"C:\repo\a.ts", "12:7:body"))
        );
        assert_eq!(search_row("a:1:2:3"), None);
        assert_eq!(search_row_column("a:1:2:3:4"), None);
        assert_eq!(search_row(" bad:1:body"), None);
        assert_eq!(search_row("ba\td:1:body"), None);
        assert_eq!(search_row("bad:1:body\t"), Some(("bad", "1:body\t")));
    }

    fn work_units(columns: bool, repeated: usize) -> usize {
        let mut body = String::from("src/data.ts:1:");
        if columns {
            body.push_str("7:");
        }
        body.push_str(&"a:".repeat(repeated));
        body.push('a');
        let mut units = 0usize;
        let _ = scan_search_row(&body, columns, |count| units += count);
        units
    }

    #[test]
    fn dense_colon_work_scales_linearly_when_input_doubles() {
        for columns in [false, true] {
            let small = work_units(columns, 2_048);
            let medium = work_units(columns, 4_096);
            let large = work_units(columns, 8_192);
            assert!(medium <= small * 2 + 64, "columns={columns}: {small} -> {medium}");
            assert!(large <= medium * 2 + 64, "columns={columns}: {medium} -> {large}");
        }
    }

    #[test]
    fn search_prefixes_never_emit_select_string_markers() {
        let mut input = String::new();
        for index in 0..15 {
            input.push_str(&format!(
                "client\\feature\\checkout\\components\\forms\\  case-{index}.js:1:foo\n"
            ));
        }
        let compact = Format::Search.compact(&input).expect("search output should compact");
        assert!(
            !compact
                .lines()
                .any(|line| line.starts_with("  case-") || line.starts_with("> case-")),
            "{compact}"
        );
    }
}
