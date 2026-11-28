use super::{err, Result};
use std::io::Read;
use std::net::{IpAddr, SocketAddr, ToSocketAddrs};
use std::time::{Duration, Instant};
use url::{Host, Url};

const MAX_REDIRECTS: usize = 3;

pub struct DownloadedPdf {
    pub bytes: Vec<u8>,
    pub source_host: String,
    pub final_url: Url,
    pub disposition: String,
}

pub fn public_address(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(address) => {
            let [a, b, c, _] = address.octets();
            !matches!(a, 0 | 10 | 127 | 224..=255)
                && !matches!((a, b), (100, 64..=127) | (169, 254) | (172, 16..=31) | (192, 168) | (198, 18..=19))
                && !matches!((a, b, c), (192, 0, 0 | 2) | (192, 88, 99) | (198, 51, 100) | (203, 0, 113))
        },
        IpAddr::V6(address) => {
            let [a, b, ..] = address.segments();
            a & 0xe000 == 0x2000 && !(a == 0x2001 && (b < 0x200 || b == 0xdb8))
                && a != 0x2002 && !(a == 0x3fff && b < 0x1000)
        },
    }
}

fn checked_url(raw: &str, base: Option<&Url>) -> Result<Url> {
    if raw.is_empty() || raw.len() > 4096 || raw.chars().any(|ch| ch <= '\u{1f}' || matches!(ch, '\u{7f}' | '\\')) {
        return Err(err("IMPORT_URL_INVALID"));
    }
    let mut url = match base { Some(base) => base.join(raw), None => Url::parse(raw) }
        .map_err(|_| err("IMPORT_URL_INVALID"))?;
    if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some()
        || url.port().is_some() || base.is_some_and(|base| base.scheme() == "https" && url.scheme() != "https")
    {
        return Err(err("IMPORT_URL_INVALID"));
    }
    match url.host().ok_or(err("IMPORT_URL_INVALID"))? {
        Host::Ipv4(address) if !public_address(address.into()) => return Err(err("IMPORT_ADDRESS_DENIED")),
        Host::Ipv6(address) if !public_address(address.into()) => return Err(err("IMPORT_ADDRESS_DENIED")),
        Host::Domain(host) => {
            let host = host.trim_end_matches('.');
            if !host.contains('.') || ["localhost", "local", "internal", "home.arpa", "lan", "intranet"].iter()
                .any(|suffix| host == *suffix || host.strip_suffix(suffix).is_some_and(|prefix| prefix.ends_with('.')))
            {
                return Err(err("IMPORT_ADDRESS_DENIED"));
            }
        },
        _ => {},
    }
    url.set_fragment(None);
    Ok(url)
}

fn resolve_pinned(url: &Url) -> Result<Vec<SocketAddr>> {
    let port = url.port_or_known_default().ok_or(err("IMPORT_URL_INVALID"))?;
    let addresses: Vec<_> = match url.host().ok_or(err("IMPORT_URL_INVALID"))? {
        Host::Ipv4(address) => vec![SocketAddr::new(address.into(), port)],
        Host::Ipv6(address) => vec![SocketAddr::new(address.into(), port)],
        Host::Domain(host) => (host, port).to_socket_addrs().map_err(|_| err("IMPORT_DOWNLOAD_FAILED"))?.take(65).collect(),
    };
    if addresses.is_empty() || addresses.len() > 64 { return Err(err("IMPORT_DOWNLOAD_FAILED")); }
    if addresses.iter().any(|address| !public_address(address.ip())) { return Err(err("IMPORT_ADDRESS_DENIED")); }
    Ok(addresses)
}

pub fn download_public_pdf(source: &str, max_bytes: u64, check: &dyn Fn() -> Result<()>) -> Result<DownloadedPdf> {
    let deadline = Instant::now() + Duration::from_secs(30);
    let mut target = checked_url(source, None)?;
    for redirects in 0..=MAX_REDIRECTS {
        check()?;
        let addresses = resolve_pinned(&target)?;
        let remaining = deadline.checked_duration_since(Instant::now()).ok_or(err("IMPORT_DOWNLOAD_FAILED"))?;
        let agent = ureq::AgentBuilder::new().redirects(0).try_proxy_from_env(false).timeout(remaining)
            .resolver(move |_: &str| Ok(addresses.clone())).build();
        let response = agent.get(target.as_str())
            .set("User-Agent", "prt-pdf-import/1")
            .set("Accept", "application/pdf,*/*;q=0.8")
            .set("Accept-Encoding", "identity").call().map_err(|_| err("IMPORT_DOWNLOAD_FAILED"))?;
        let status = response.status();
        if (300..400).contains(&status) {
            if redirects == MAX_REDIRECTS { return Err(err("IMPORT_REDIRECT_INVALID")); }
            let location = response.header("Location").ok_or(err("IMPORT_REDIRECT_INVALID"))?;
            target = checked_url(location, Some(&target))?;
            continue;
        }
        if !(200..300).contains(&status) || response.header("Content-Encoding").is_some_and(|value| value != "identity") {
            return Err(err("IMPORT_DOWNLOAD_FAILED"));
        }
        if response.header("Content-Length").and_then(|value| value.parse::<u64>().ok()).is_some_and(|size| size > max_bytes) {
            return Err(err("FILE_TOO_LARGE"));
        }
        let disposition = response.header("Content-Disposition").unwrap_or("").to_owned();
        let mut bytes = Vec::new();
        let mut reader = response.into_reader().take(max_bytes + 1);
        reader.read_to_end(&mut bytes).map_err(|_| err("IMPORT_DOWNLOAD_FAILED"))?;
        if bytes.len() as u64 > max_bytes { return Err(err("FILE_TOO_LARGE")); }
        if Instant::now() > deadline { return Err(err("IMPORT_DOWNLOAD_FAILED")); }
        check()?;
        if !bytes[..bytes.len().min(1024)].windows(5).any(|window| window == b"%PDF-") { return Err(err("INVALID_PDF")); }
        let source_host = target.host_str().unwrap_or("").trim_matches(['[', ']']).trim_end_matches('.').to_owned();
        return Ok(DownloadedPdf { bytes, source_host, final_url: target, disposition });
    }
    Err(err("IMPORT_REDIRECT_INVALID"))
}
