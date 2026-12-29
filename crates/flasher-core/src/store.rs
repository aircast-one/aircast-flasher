use serde::Deserialize;

#[derive(Deserialize)]
struct Catalog {
    extensions: Vec<Entry>,
}

#[derive(Deserialize)]
struct Entry {
    id: String,
}

pub fn found(catalog: &str) -> Result<Vec<String>, String> {
    serde_json::from_str::<Catalog>(catalog)
        .map(|catalog| {
            catalog
                .extensions
                .into_iter()
                .map(|entry| entry.id)
                .collect()
        })
        .map_err(|_| "the extension store sent something Flasher can't read".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_search_answers_with_ids_in_the_stores_order() {
        assert_eq!(
            found(r#"{"extensions":[{"id":"@jane/b"},{"id":"@aircast/a"}]}"#),
            Ok(vec!["@jane/b".to_string(), "@aircast/a".to_string()])
        );
        assert!(found("<html>").is_err());
    }
}
