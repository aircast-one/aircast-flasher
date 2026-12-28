use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Deb {
    pub name: String,
    pub version: semver::Version,
    pub filename: String,
    pub sha256: String,
    pub size: u64,
    fields: HashMap<String, String>,
}

impl Deb {
    pub fn field(&self, name: &str) -> Option<&str> {
        self.fields.get(name).map(String::as_str)
    }

    pub fn names(&self, field: &str) -> Vec<&str> {
        self.field(field)
            .unwrap_or_default()
            .split([',', '|'])
            .filter_map(|entry| entry.split_whitespace().next())
            .collect()
    }
}

pub fn newest(index: &str, usable: impl Fn(&Deb) -> bool) -> Vec<Deb> {
    let all: Vec<Deb> = index
        .lines()
        .collect::<Vec<_>>()
        .split(|line| line.trim().is_empty())
        .filter_map(deb)
        .filter(usable)
        .collect();
    all.iter()
        .filter(|deb| {
            !all.iter()
                .any(|other| other.name == deb.name && other.version > deb.version)
        })
        .cloned()
        .collect()
}

fn deb(stanza: &[&str]) -> Option<Deb> {
    let fields: HashMap<String, String> = stanza
        .iter()
        .filter(|line| !line.starts_with([' ', '\t']))
        .filter_map(|line| line.split_once(':'))
        .map(|(key, value)| (key.to_string(), value.trim().to_string()))
        .collect();
    ["arm64", "armhf", "all"]
        .contains(&fields.get("Architecture")?.as_str())
        .then_some(())?;
    let name = fields
        .get("Package")
        .filter(|name| is_package_name(name))?
        .clone();
    let version = semver::Version::parse(&fields.get("Version")?.replace('~', "-")).ok()?;
    let sha256 = fields
        .get("SHA256")
        .filter(|s| s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit()))?
        .to_ascii_lowercase();
    let filename = fields
        .get("Filename")
        .filter(|f| !f.starts_with('/') && !f.split('/').any(|part| part == ".."))?
        .clone();
    let size = fields
        .get("Size")
        .and_then(|s| s.parse().ok())
        .unwrap_or_default();
    Some(Deb {
        name,
        version,
        filename,
        sha256,
        size,
        fields,
    })
}

fn is_package_name(name: &str) -> bool {
    name.starts_with(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit())
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "+-.".contains(c))
}
