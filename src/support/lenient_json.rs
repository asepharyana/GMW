use serde_json::Value;

/// Extract JSON from an LLM response that may wrap it in markdown fences,
/// include prose before/after, or contain trailing commas.
pub fn extract_lenient_json(raw: &str) -> Option<Value> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        return Some(v);
    }

    // Strip markdown code fences if present
    let unfenced = strip_code_fences(trimmed);
    if let Ok(v) = serde_json::from_str::<Value>(&unfenced) {
        return Some(v);
    }

    // Find first balanced {...} or [...]
    if let Some(slice) = find_balanced_json(&unfenced) {
        if let Ok(v) = serde_json::from_str::<Value>(slice) {
            return Some(v);
        }
        let repaired = remove_trailing_commas(slice);
        if let Ok(v) = serde_json::from_str::<Value>(&repaired) {
            return Some(v);
        }
    }

    None
}

fn strip_code_fences(input: &str) -> String {
    let mut lines = Vec::new();
    let mut in_fence = false;
    let mut found_fence = false;

    for line in input.lines() {
        let t = line.trim();
        if t.starts_with("```") {
            found_fence = true;
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            lines.push(line);
        }
    }

    if found_fence && !lines.is_empty() {
        lines.join("\n")
    } else {
        input.to_string()
    }
}

fn find_balanced_json(input: &str) -> Option<&str> {
    let start_idx = input.find(['{', '['])?;
    let open = input.as_bytes()[start_idx];
    let close = if open == b'{' { b'}' } else { b']' };

    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;

    for (offset, &b) in input.as_bytes()[start_idx..].iter().enumerate() {
        if escaped {
            escaped = false;
            continue;
        }
        if b == b'\\' && in_string {
            escaped = true;
            continue;
        }
        if b == b'"' {
            in_string = !in_string;
            continue;
        }
        if in_string {
            continue;
        }
        if b == open {
            depth += 1;
        } else if b == close {
            depth -= 1;
            if depth == 0 {
                return Some(&input[start_idx..=start_idx + offset]);
            }
        }
    }

    None
}

fn remove_trailing_commas(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    let mut in_string = false;
    let mut escaped = false;

    while i < bytes.len() {
        let b = bytes[i];
        if escaped {
            out.push(b);
            escaped = false;
            i += 1;
            continue;
        }
        if b == b'\\' && in_string {
            out.push(b);
            escaped = true;
            i += 1;
            continue;
        }
        if b == b'"' {
            in_string = !in_string;
            out.push(b);
            i += 1;
            continue;
        }
        if !in_string && b == b',' {
            let mut j = i + 1;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j < bytes.len() && (bytes[j] == b'}' || bytes[j] == b']') {
                i += 1;
                continue;
            }
        }
        out.push(b);
        i += 1;
    }

    String::from_utf8(out).unwrap_or_else(|_| input.to_string())
}
