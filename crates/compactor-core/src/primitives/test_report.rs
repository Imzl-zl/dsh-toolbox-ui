#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TestFailure {
    pub name: String,
    pub location: Option<String>,
    pub details: Vec<String>,
    pub omitted_lines: usize,
}

pub fn render_failures_section(header: &str, expected_failed: usize, failures: &[TestFailure]) -> String {
    let mut out = String::new();
    out.push_str(header);
    out.push('\n');
    out.push_str(&format!("FAILURES ({}/{}):\n", failures.len(), expected_failed));
    for (index, failure) in failures.iter().enumerate() {
        if let Some(loc) = &failure.location {
            out.push_str(&format!("{}. {} ({})\n", index + 1, failure.name, loc));
        } else {
            out.push_str(&format!("{}. {}\n", index + 1, failure.name));
        }
        for detail in &failure.details {
            out.push_str(&format!("   {}\n", detail));
        }
    }
    out
}
