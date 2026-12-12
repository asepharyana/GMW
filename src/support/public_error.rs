/// Return a fixed public description without echoing provider URLs, credentials,
/// request bodies, message content, or other internal error details.
pub fn public_error_summary(raw: Option<&str>) -> Option<&'static str> {
    let raw = raw.map(str::trim).filter(|value| !value.is_empty())?;
    // New workers persist these fixed messages; older rows may still contain
    // arbitrary upstream errors, so preserve only our exact approved wording.
    const SAFE_SUMMARIES: &[&str] = &[
        "Bot tidak memiliki izin yang diperlukan untuk menjalankan tindakan.",
        "Layanan analisis tidak merespons dalam batas waktu.",
        "Batas permintaan layanan tercapai; pemrosesan perlu dicoba kembali.",
        "Hasil analisis tidak lengkap atau tidak valid; penjelasan yang dapat digunakan belum tersedia.",
        "Layanan menolak autentikasi; konfigurasi perlu diperiksa oleh pengelola.",
        "Pemrosesan sebelumnya terhenti sebelum selesai dan perlu dicoba kembali.",
        "Layanan sementara tidak tersedia; pemrosesan perlu dicoba kembali.",
        "Pemrosesan gagal. Detail internal disembunyikan; pengelola perlu memeriksa layanan.",
    ];
    if let Some(summary) = SAFE_SUMMARIES.iter().find(|summary| **summary == raw) {
        return Some(summary);
    }
    let error = raw.to_lowercase();
    Some(
        if error.contains("missing permissions")
            || error.contains("missing access")
            || error.contains("50013")
            || error.contains("50001")
        {
            "Bot tidak memiliki izin yang diperlukan untuk menjalankan tindakan."
        } else if error.contains("timeout") || error.contains("timed out") || error.contains("deadline") {
            "Layanan analisis tidak merespons dalam batas waktu."
        } else if error.contains("429") || error.contains("rate limit") || error.contains("too many requests") {
            "Batas permintaan layanan tercapai; pemrosesan perlu dicoba kembali."
        } else if error.contains("invalid")
            || error.contains("parse")
            || error.contains("json")
            || error.contains("missing verdict")
            || error.contains("missing explanation")
        {
            "Hasil analisis tidak lengkap atau tidak valid; penjelasan yang dapat digunakan belum tersedia."
        } else if error.contains("401") || error.contains("unauthorized") || error.contains("authentication") {
            "Layanan menolak autentikasi; konfigurasi perlu diperiksa oleh pengelola."
        } else if error.contains("lease expired") || error.contains("worker died") {
            "Pemrosesan sebelumnya terhenti sebelum selesai dan perlu dicoba kembali."
        } else if error.contains("503")
            || error.contains("502")
            || error.contains("unavailable")
            || error.contains("connection")
        {
            "Layanan sementara tidak tersedia; pemrosesan perlu dicoba kembali."
        } else {
            "Pemrosesan gagal. Detail internal disembunyikan; pengelola perlu memeriksa layanan."
        },
    )
}

#[cfg(test)]
mod tests {
    use super::public_error_summary;

    #[test]
    fn errors_expose_a_fixed_description_without_provider_secrets() {
        for raw in [
            "HTTP 401 at https://provider.example?api_key=secret-abc Authorization: Bearer token-xyz",
            "timeout sending message content: private conversation",
            "Unknown upstream failure: password=hunter2",
            "Missing Permissions (50013): https://discord.example/token-secret",
        ] {
            let summary = public_error_summary(Some(raw)).expect("public summary");
            assert!(!summary.contains("secret"));
            assert!(!summary.contains("token-xyz"));
            assert!(!summary.contains("private conversation"));
            assert!(!summary.contains("hunter2"));
            assert!(!summary.contains("https://"));
        }
        assert_eq!(public_error_summary(None), None);
        assert_eq!(public_error_summary(Some("  ")), None);
        let timeout = public_error_summary(Some("request timeout api_key=secret"));
        assert_eq!(public_error_summary(timeout), timeout);
    }
}
