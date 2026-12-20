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

    // Find a balanced {...} or [...]. Prose before the payload may contain
    // brackets of its own (citations, markdown links), so try every candidate
    // start instead of only the first one. A citation like [1] is valid JSON but
    // not the payload we are looking for, so prefer objects / arrays of objects.
    let bytes = unfenced.as_bytes();
    let mut search_from = 0usize;
    let mut fallback: Option<Value> = None;
    while search_from < bytes.len() {
        let Some(rel) = unfenced[search_from..].find(['{', '[']) else {
            break;
        };
        let start = search_from + rel;
        if let Some(slice) = find_balanced_json_at(&unfenced, start) {
            let parsed = serde_json::from_str::<Value>(slice).or_else(|_| {
                let repaired = remove_trailing_commas(slice);
                serde_json::from_str::<Value>(&repaired)
            });
            if let Ok(v) = parsed {
                if is_payload_shape(&v) {
                    return Some(v);
                }
                if fallback.is_none() {
                    fallback = Some(v);
                }
            }
        }
        search_from = start + 1;
    }

    fallback
}

fn is_payload_shape(value: &Value) -> bool {
    match value {
        Value::Object(_) => true,
        Value::Array(items) => items.is_empty() || items.iter().any(Value::is_object),
        _ => false,
    }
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

fn find_balanced_json_at(input: &str, start_idx: usize) -> Option<&str> {
    let open = *input.as_bytes().get(start_idx)?;
    if open != b'{' && open != b'[' {
        return None;
    }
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
