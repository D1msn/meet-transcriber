//! One local binding per meeting. Never trust a sidecar from a shared recording folder.
//! No API credentials, endpoint paths, proxy URLs or executable paths go into the UI or binding.
use crate::provider::{
    detect_providers, find_binary, normalize_provider_alias, resolve_provider, LlmConfig,
    DEFAULT_API_MODEL,
};
use meet_core::{paths::write_atomic, settings::LlmSettings, AppPaths};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use url::Url;

const CHANGED: &str =
    "Получатель изменился. Откройте выбор модели и подтвердите адрес для этой встречи.";
const STORAGE: &str = "Не удалось проверить получателя встречи. Запрос не отправлен.";
static WRITE: Mutex<()> = Mutex::new(());

fn digest(value: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(value))
}

#[derive(Clone, Serialize, Deserialize)]
struct Binding {
    provider: String,
    model: Option<String>,
    auto: bool,
    recipient: String,
    origin: Option<String>,
}

#[derive(Serialize)]
pub struct Destination {
    pub provider: String,
    pub origin: Option<String>,
    pub kind: &'static str,
    pub available: bool,
}

#[derive(Serialize)]
pub struct RouteView {
    pub revision: String,
    pub current: Destination,
    pub model: Option<String>,
    pub default_model: bool,
    pub auto: bool,
    pub blocked: bool,
    pub bound: bool,
    pub choices: Vec<Destination>,
    pub api_default: &'static str,
}

fn address(cfg: &LlmConfig) -> Option<Url> {
    let raw = cfg.openai_base_url.as_deref()?.trim();
    if raw.contains(['\\', '\r', '\n', '\t']) {
        return None;
    }
    Url::parse(raw)
        .ok()
        .filter(|u| matches!(u.scheme(), "http" | "https") && u.has_host())
}

pub(crate) fn origin(cfg: &LlmConfig) -> Option<String> {
    address(cfg).map(|u| u.origin().ascii_serialization())
}

fn destination(
    provider: &str,
    cfg: &LlmConfig,
    settings: &LlmSettings,
    available: bool,
) -> Destination {
    let mut out = Destination {
        provider: provider.into(),
        origin: None,
        kind: "unknown",
        available,
    };
    if provider == "openai" {
        out.origin = origin(cfg);
        out.available &= out.origin.is_some();
        if let Some(url) = address(cfg) {
            let local = match url.host() {
                Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
                Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
                Some(url::Host::Domain("localhost")) => true,
                _ => false,
            };
            let trusted = settings
                .extra
                .get("trusted_openai_origin")
                .and_then(|v| v.as_str());
            out.kind = if local {
                "loopback"
            } else if url.scheme() == "https"
                && trusted.is_some()
                && trusted == out.origin.as_deref()
            {
                "trusted"
            } else {
                "external"
            };
        }
    }
    out
}

fn recipient(cfg: &LlmConfig) -> String {
    let endpoint = if cfg.provider == "openai" {
        cfg.openai_base_url
            .as_deref()
            .map(str::trim)
            .map(String::from)
    } else if matches!(cfg.provider.as_str(), "agy" | "claude" | "codex") {
        find_binary(&cfg.provider).map(|path| path.to_string_lossy().into_owned())
    } else {
        None
    };
    digest(serde_json::to_vec(&(&cfg.provider, endpoint, &cfg.proxy)).unwrap())
}

fn configured(settings: &LlmSettings) -> LlmConfig {
    let mut cfg = LlmConfig::from(settings);
    cfg.provider = resolve_provider(&cfg).unwrap_or_else(|_| "auto".into());
    cfg
}

fn binding(cfg: &LlmConfig, auto: bool) -> Binding {
    Binding {
        provider: cfg.provider.clone(),
        model: cfg.model.clone(),
        auto,
        recipient: recipient(cfg),
        origin: if cfg.provider == "openai" {
            origin(cfg)
        } else {
            None
        },
    }
}

fn model_name(cfg: &LlmConfig) -> Option<String> {
    cfg.model
        .as_deref()
        .map(str::trim)
        .filter(|m| !m.is_empty())
        .or_else(|| (cfg.provider == "openai").then_some(DEFAULT_API_MODEL))
        .map(String::from)
}

/// The key is local to this installation. A copied recording doesn't grant consent.
#[derive(Debug, Clone)]
pub struct MeetingRoute(PathBuf);
impl MeetingRoute {
    pub fn new(paths: &AppPaths, folder: &Path) -> Self {
        // Also distinguish a newly created folder at a previously used path (e.g. after discard).
        let resolved = fs::canonicalize(folder).unwrap_or_else(|_| folder.to_path_buf());
        let identity = fs::metadata(&resolved).and_then(|m| m.created()).ok();
        let mut bytes = resolved.as_os_str().as_encoded_bytes().to_vec();
        if let Some(created) = identity {
            bytes.extend_from_slice(format!("/{created:?}").as_bytes());
        }
        let key = digest(bytes);
        Self(
            paths
                .data_dir
                .join("meeting-routes")
                .join(format!("{key}.json")),
        )
    }
    fn read(&self) -> Result<Option<Binding>, String> {
        match fs::read(&self.0) {
            Ok(raw) => serde_json::from_slice(&raw)
                .map(Some)
                .map_err(|_| STORAGE.into()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err(STORAGE.into()),
        }
    }
    fn save(&self, pin: &Binding) -> Result<(), String> {
        write_atomic(&self.0, &serde_json::to_vec(pin).map_err(|_| STORAGE)?)
            .map_err(|_| STORAGE.into())
    }
    /// Call only for a newly created recording (not when opening an old one).
    pub fn start(&self, settings: &LlmSettings) -> Result<(), String> {
        self.start_with_history(settings, None)
    }
    /// A pre-recording conversation may be carried into this recording. It is not
    /// permission to pass that conversation to a different configured recipient.
    pub fn start_with_history(
        &self,
        settings: &LlmSettings,
        history: Option<&Self>,
    ) -> Result<(), String> {
        let _lock = WRITE.lock().map_err(|_| STORAGE)?;
        if self.read()?.is_some() {
            // Never replace an existing binding when a second process observes the same folder.
            return Ok(());
        }
        let next = binding(
            &configured(settings),
            matches!(settings.provider.trim(), "auto" | ""),
        );
        if let Some(source) = history {
            let previous = source.read()?.ok_or(CHANGED)?;
            if previous.recipient != next.recipient {
                return Err(CHANGED.into());
            }
        }
        self.save(&next)
    }
    /// Only for an active recording being discarded, never for a saved meeting.
    pub fn discard(&self) -> Result<(), String> {
        let _lock = WRITE.lock().map_err(|_| STORAGE)?;
        match fs::remove_file(&self.0) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(STORAGE.into()),
        }
    }
    /// A concurrent switch in another window must not retarget a queued first message.
    pub fn revision_after_binding(
        &self,
        settings: &LlmSettings,
        cfg: &LlmConfig,
    ) -> Result<String, String> {
        let _lock = WRITE.lock().map_err(|_| STORAGE)?;
        let guard = cfg.guard.as_ref().ok_or(CHANGED)?;
        if guard.route.0 != self.0 {
            return Err(CHANGED.into());
        }
        guard.check(cfg)?;
        let view = self.view(settings)?;
        if view.blocked || !view.bound {
            return Err(CHANGED.into());
        }
        Ok(view.revision)
    }
    pub fn view(&self, settings: &LlmSettings) -> Result<RouteView, String> {
        let mut cfg = configured(settings);
        let choices: Vec<_> = detect_providers(&cfg)
            .into_iter()
            .map(|p| destination(&p.id, &cfg, settings, p.available))
            .collect();
        let pin = self.read()?;
        let revision = digest(
            serde_json::to_vec(&(
                &self.0,
                &pin,
                &cfg.provider,
                &settings.provider,
                &cfg.model,
                origin(&cfg),
                &cfg.openai_base_url,
                &cfg.proxy,
                &choices,
            ))
            .map_err(|_| STORAGE)?,
        );
        let mut auto = matches!(settings.provider.trim(), "auto" | "");
        if let Some(ref p) = pin {
            cfg.provider = p.provider.clone();
            cfg.model = p.model.clone();
            auto = p.auto;
        }
        let available = choices
            .iter()
            .any(|d| d.provider == cfg.provider && d.available);
        let mut current = destination(&cfg.provider, &cfg, settings, available);
        let changed = pin.as_ref().is_some_and(|p| p.recipient != recipient(&cfg));
        if changed {
            current.origin = pin.as_ref().and_then(|p| p.origin.clone());
            current.kind = "unknown";
            current.available = false;
        }
        Ok(RouteView {
            revision,
            current,
            auto,
            model: model_name(&cfg),
            default_model: cfg.model.is_none(),
            blocked: changed || !available,
            bound: pin.is_some(),
            choices,
            api_default: DEFAULT_API_MODEL,
        })
    }
    /// Fail closed for non-interactive callers. Auto is resolved only on binding, never at dispatch.
    pub fn config(&self, settings: &LlmSettings) -> Result<LlmConfig, String> {
        let p = self.read()?.ok_or(CHANGED)?;
        let mut cfg = LlmConfig::from(settings);
        cfg.guard = Some(DispatchGuard::new(self, Some(&p), &p));
        cfg.provider = p.provider;
        cfg.model = p.model;
        if !matches!(cfg.provider.as_str(), "openai" | "agy" | "claude" | "codex")
            || recipient(&cfg) != p.recipient
            || (cfg.provider == "openai" && address(&cfg).is_none())
        {
            return Err(CHANGED.into());
        }
        Ok(cfg)
    }
    pub fn plan(
        &self,
        settings: &LlmSettings,
        provider: Option<&str>,
        model: Option<&str>,
        reset: bool,
        revision: Option<&str>,
    ) -> Result<Plan, String> {
        let _lock = WRITE.lock().map_err(|_| STORAGE)?;
        let view = self.view(settings)?;
        if revision.is_some_and(|v| v != view.revision) {
            return Err(CHANGED.into());
        }
        let mut cfg = configured(settings);
        let mut auto = matches!(settings.provider.trim(), "auto" | "");
        if let Some(provider) = provider {
            let requested = normalize_provider_alias(provider);
            if !matches!(requested.as_str(), "auto" | "") {
                cfg.provider = requested;
                cfg.model = None;
                auto = false;
            }
        } else if !reset && view.bound {
            cfg = self.config(settings)?;
            auto = view.auto;
        }
        if let Some(m) = model {
            cfg.model = Some(m.trim().to_owned()).filter(|s| !s.is_empty());
        }
        if cfg.model.as_deref().is_some_and(|id| {
            id.len() > 512
                || id.chars().any(|c| {
                    c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
                })
        }) {
            return Err("Некорректный идентификатор модели".into());
        }
        let dest = view
            .choices
            .iter()
            .find(|c| c.provider == cfg.provider && c.available)
            .ok_or("Провайдер недоступен. Проверьте настройки ИИ.")?;
        let pin = binding(&cfg, auto);
        let previous = self.read()?;
        let prompt = if previous
            .as_ref()
            .is_some_and(|p| p.recipient == pin.recipient)
        {
            None
        } else {
            let from = previous
                .as_ref()
                .map(|p| p.origin.as_ref().unwrap_or(&p.provider).clone())
                .unwrap_or_else(|| "не закреплён".into());
            let to = dest
                .origin
                .clone()
                .unwrap_or_else(|| format!("{} CLI (конечный адрес неизвестен)", dest.provider));
            let name = model_name(&cfg).unwrap_or_else(|| "по умолчанию".into());
            Some(format!("Было: {from}\nНовый получатель: {to}\nМодель: {name}\n\nПолучатель сможет получить текст встречи, историю чата и вложения. Путь API и прокси скрыты и могут отличаться."))
        };
        cfg.guard = Some(DispatchGuard::new(self, previous.as_ref(), &pin));
        Ok(Plan {
            route: self.clone(),
            revision: view.revision,
            pin,
            cfg,
            prompt,
            bound: view.bound,
        })
    }
}

pub struct Plan {
    route: MeetingRoute,
    revision: String,
    pin: Binding,
    cfg: LlmConfig,
    pub prompt: Option<String>,
    pub bound: bool,
}
impl Plan {
    /// Recheck after the dialog, without holding settings or route locks while waiting.
    pub fn finish(
        mut self,
        settings: &LlmSettings,
        confirmed: bool,
        persist: bool,
    ) -> Result<LlmConfig, String> {
        if self.prompt.is_some() && !confirmed {
            return Err(CHANGED.into());
        }
        let _lock = WRITE.lock().map_err(|_| STORAGE)?;
        if self.route.view(settings)?.revision != self.revision
            || recipient(&self.cfg) != self.pin.recipient
        {
            return Err(CHANGED.into());
        }
        if persist {
            self.route.save(&self.pin)?;
            self.cfg.guard = Some(DispatchGuard::new(&self.route, Some(&self.pin), &self.pin));
        }
        Ok(self.cfg)
    }
}

// A single background job may issue several requests. An already authorized one-shot
// override can differ from the binding but must not outlive a change of binding.
#[derive(Debug, Clone)]
pub(crate) struct DispatchGuard {
    route: MeetingRoute,
    previous: String,
    target: String,
}
impl DispatchGuard {
    fn new(route: &MeetingRoute, previous: Option<&Binding>, target: &Binding) -> Self {
        Self {
            route: route.clone(),
            previous: digest(serde_json::to_vec(&previous).unwrap()),
            target: target.recipient.clone(),
        }
    }
    pub(crate) fn check(&self, cfg: &LlmConfig) -> Result<(), String> {
        if digest(serde_json::to_vec(&self.route.read()?).map_err(|_| STORAGE)?) != self.previous
            || recipient(cfg) != self.target
        {
            return Err(CHANGED.into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn server(url: &str) -> LlmSettings {
        LlmSettings {
            provider: "openai".into(),
            openai_base_url: Some(url.into()),
            proxy: Some("none".into()),
            ..Default::default()
        }
    }

    #[test]
    fn no_implicit_trust_or_secrets_in_ui_or_binding() {
        let tmp = tempdir().unwrap();
        let route = MeetingRoute::new(&AppPaths::from_data_dir(tmp.path()), tmp.path());
        let mut settings =
            server("https://user:password@10.0.0.3:8443/path-secret?token=hidden#frag");
        settings.model = Some("local-trusted".into());
        settings.proxy = Some("https://proxy-user:hidden@proxy.test".into());
        route.start(&settings).unwrap();
        let view = route.view(&settings).unwrap();
        assert_eq!(
            view.current.origin.as_deref(),
            Some("https://10.0.0.3:8443")
        );
        assert_eq!(view.current.kind, "external");
        let encoded = format!(
            "{}{}",
            serde_json::to_string(&view).unwrap(),
            fs::read_to_string(&route.0).unwrap()
        );
        for secret in [
            "user",
            "password",
            "path-secret",
            "hidden",
            "frag",
            "proxy.test",
        ] {
            assert!(!encoded.contains(secret));
        }
        settings.extra.insert(
            "trusted_openai_origin".into(),
            "https://10.0.0.3:8443".into(),
        );
        assert_eq!(route.view(&settings).unwrap().current.kind, "trusted");
        for (addr, kind) in [
            ("https://10.0.0.3:8444", "external"),
            ("https://localhost.example.test", "external"),
            ("http://[::1]:8000", "loopback"),
            ("http://127.1.2.3", "loopback"),
            ("http://localhost:9000", "loopback"),
            ("file:///bad", "unknown"),
        ] {
            settings.openai_base_url = Some(addr.into());
            let cfg = configured(&settings);
            assert_eq!(destination("openai", &cfg, &settings, true).kind, kind);
            assert_eq!(destination("codex", &cfg, &settings, true).kind, "unknown");
        }
    }

    #[test]
    fn fail_closed_until_confirmed_and_reject_stale_dialog() {
        let tmp = tempdir().unwrap();
        let paths = AppPaths::from_data_dir(tmp.path());
        let route = MeetingRoute::new(&paths, tmp.path());
        let first = server("https://example.test/a");
        let next = server("https://example.test/b");
        let mut changed = next.clone();
        changed.proxy = Some("http://proxy.test".into());
        assert!(route.config(&first).is_err());
        let unbound = route.plan(&first, None, None, false, None).unwrap();
        assert!(unbound.prompt.is_some());
        assert!(unbound.finish(&first, false, true).is_err());
        route.start(&first).unwrap();
        let old_job = route.config(&first).unwrap();
        let before = route.view(&first).unwrap();
        assert!(before.default_model);
        assert_eq!(before.model.as_deref(), Some(DEFAULT_API_MODEL));
        route.start(&next).unwrap();
        assert!(route.config(&next).is_err());
        assert!(route.view(&next).unwrap().blocked);
        assert!(route
            .plan(&next, Some("openai"), None, false, Some(&before.revision))
            .is_err());
        let switch = || {
            route
                .plan(&next, Some("openai"), Some("demo"), false, None)
                .unwrap()
        };
        assert!(switch().prompt.is_some());
        assert!(switch().finish(&next, false, true).is_err());
        assert!(switch().finish(&changed, true, true).is_err());
        assert!(route.config(&next).is_err());
        let once = switch().finish(&next, true, false).unwrap();
        assert!(route.config(&next).is_err());
        assert!(once.guard.as_ref().unwrap().check(&once).is_ok());
        switch().finish(&next, true, true).unwrap();
        assert_eq!(route.config(&next).unwrap().model.as_deref(), Some("demo"));
        assert!(route.config(&changed).is_err());
        assert!(old_job.guard.as_ref().unwrap().check(&old_job).is_err());
        assert!(once.guard.as_ref().unwrap().check(&once).is_err());
        fs::write(&route.0, "bad data").unwrap();
        assert!(route.config(&next).is_err());
        assert!(route.plan(&next, None, None, true, None).is_err());
    }

    #[test]
    fn model_selection_is_per_meeting_and_survives_global_changes() {
        let tmp = tempdir().unwrap();
        let paths = AppPaths::from_data_dir(tmp.path());
        let a = MeetingRoute::new(&paths, &tmp.path().join("a"));
        let b = MeetingRoute::new(&paths, &tmp.path().join("b"));
        let mut settings = server("https://example.test/v1");
        settings.model = Some("initial".into());
        a.start(&settings).unwrap();
        b.start(&settings).unwrap();
        let update = a.plan(&settings, None, Some("new"), false, None).unwrap();
        assert!(update.prompt.is_none());
        update.finish(&settings, false, true).unwrap();
        assert_eq!(settings.model.as_deref(), Some("initial"));
        settings.provider = "codex".into();
        settings.model = None;
        assert_eq!(a.config(&settings).unwrap().model.as_deref(), Some("new"));
        assert_eq!(b.config(&settings).unwrap().provider, "openai");
        assert_eq!(
            b.config(&settings).unwrap().model.as_deref(),
            Some("initial")
        );
        let reset = a
            .plan(&settings, Some("openai"), None, false, None)
            .unwrap();
        assert!(reset
            .finish(&settings, false, true)
            .unwrap()
            .model
            .is_none());
    }

    #[test]
    fn prechat_does_not_authorize_another_recipient_or_inherit_the_hud_model() {
        let tmp = tempdir().unwrap();
        let paths = AppPaths::from_data_dir(tmp.path());
        let route = |name: &str| MeetingRoute::new(&paths, &tmp.path().join(name));
        let hud = route("idle-hud");
        let recording = route("first");
        let same = route("second");
        let mut a = server("https://example.test/a");
        let b = server("https://example.test/b");
        assert!(recording.start_with_history(&b, Some(&hud)).is_err());
        hud.start(&a).unwrap();
        a.model = Some("recording-model".into());
        same.start_with_history(&a, Some(&hud)).unwrap();
        assert_eq!(same.config(&a).unwrap().model, a.model);
        assert!(hud.config(&a).unwrap().model.is_none());
        assert!(recording.start_with_history(&b, Some(&hud)).is_err());
        let ask = || recording.plan(&b, None, None, false, None).unwrap();
        assert!(ask().prompt.is_some());
        assert!(ask().finish(&b, false, true).is_err());
        assert!(recording.config(&b).is_err());
        let allowed = ask().finish(&b, true, true).unwrap();
        assert!(recording.revision_after_binding(&b, &allowed).is_ok());
        assert!(recording.revision_after_binding(&a, &allowed).is_err());
        recording
            .plan(&a, Some("openai"), None, false, None)
            .unwrap()
            .finish(&a, true, true)
            .unwrap();
        assert!(recording.revision_after_binding(&a, &allowed).is_err());
        recording.discard().unwrap();
        assert!(!recording.view(&a).unwrap().bound);
        assert!(hud.config(&a).is_ok());
        assert!(same.config(&a).is_ok());
    }

    #[test]
    fn synthetic_server_receives_nothing_after_a_change_or_redirect() {
        use crate::provider::{complete, LlmRequest};
        use std::{
            io::{Read, Write},
            net::TcpListener,
            time::Duration,
        };
        let initial = TcpListener::bind("127.0.0.1:0").unwrap();
        let other = TcpListener::bind("127.0.0.1:0").unwrap();
        other.set_nonblocking(true).unwrap();
        let next_addr = other.local_addr().unwrap();
        let settings = server(&format!("http://{}/v1", initial.local_addr().unwrap()));
        let next = server(&format!("http://{next_addr}/v1"));
        let tmp = tempdir().unwrap();
        let route = MeetingRoute::new(&AppPaths::from_data_dir(tmp.path()), tmp.path());
        route.start(&settings).unwrap();
        let mut cfg = route.config(&settings).unwrap();
        cfg.openai_api_key = None;
        let request = LlmRequest {
            prompt: "synthetic sample".into(),
            ..Default::default()
        };
        let listener = std::thread::spawn(move || {
            let (mut client, _) = initial.accept().unwrap();
            client
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut raw = vec![];
            while !String::from_utf8_lossy(&raw).contains("synthetic sample") {
                let mut buf = [0; 1024];
                let len = client.read(&mut buf).unwrap();
                assert!(len > 0 && raw.len() < 32768);
                raw.extend_from_slice(&buf[..len]);
            }
            assert!(String::from_utf8_lossy(&raw).contains(DEFAULT_API_MODEL));
            write!(client,"HTTP/1.1 307 Temporary Redirect\r\nLocation: http://{next_addr}/v1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
        });
        assert!(complete(&cfg, &request).is_err());
        listener.join().unwrap();
        assert!(route.config(&next).is_err());
        cfg.openai_base_url = next.openai_base_url;
        assert!(complete(&cfg, &request)
            .unwrap_err()
            .to_string()
            .contains(CHANGED));
        assert_eq!(
            other.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    }
}
