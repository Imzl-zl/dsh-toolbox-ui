pub fn strip_ansi_sequences(input: &str, preserve_cr: bool) -> (String, usize) {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut ansi_removed = 0usize;
    let mut idx = 0;

    while idx < bytes.len() {
        let byte = bytes[idx];
        if byte == 0x1b {
            let start = idx;
            idx += 1;
            if idx >= bytes.len() {
                ansi_removed += idx - start;
                break;
            }
            match bytes[idx] {
                b'[' => {
                    idx += 1;
                    while idx < bytes.len() {
                        let current = bytes[idx];
                        idx += 1;
                        if (0x40..=0x7e).contains(&current) {
                            break;
                        }
                    }
                }
                b']' => {
                    idx += 1;
                    while idx < bytes.len() {
                        let current = bytes[idx];
                        idx += 1;
                        if current == 0x07 {
                            break;
                        }
                        if current == 0x1b && idx < bytes.len() && bytes[idx] == b'\\' {
                            idx += 1;
                            break;
                        }
                    }
                }
                _ => {
                    if let Some(ch) = input[idx..].chars().next() {
                        idx += ch.len_utf8();
                    } else {
                        break;
                    }
                }
            }
            ansi_removed += idx - start;
            continue;
        }

        if !preserve_cr && byte == b'\r' {
            if idx + 1 < bytes.len() && bytes[idx + 1] == b'\n' {
                idx += 2;
            } else {
                idx += 1;
            }
            out.push('\n');
            continue;
        }

        let Some(ch) = input[idx..].chars().next() else {
            break;
        };
        out.push(ch);
        idx += ch.len_utf8();
    }

    (out, ansi_removed)
}

pub fn clean_terminal_text(input: &str) -> String {
    strip_ansi_sequences(input, false).0
}

#[cfg(test)]
mod tests {
    use super::clean_terminal_text;

    #[test]
    fn strips_csi_osc_and_normalizes_crlf() {
        let raw = "\x1b[31mFAILED\x1b[0m tests\\a.py\r\n\x1b]0;title\x07\x1b[1;32m2 passed\x1b[0m\r\n";
        assert_eq!(clean_terminal_text(raw), "FAILED tests\\a.py\n2 passed\n");
    }

    #[test]
    fn preserves_utf8_text() {
        let raw = "\x1b[33m警告\x1b[0m：断言失败\r\n";
        assert_eq!(clean_terminal_text(raw), "警告：断言失败\n");
    }

    #[test]
    fn never_panics_on_esc_followed_by_multibyte_utf8() {
        let raw = "\x1b中文\x1b🚀ok";
        assert_eq!(clean_terminal_text(raw), "文ok");
    }
}
