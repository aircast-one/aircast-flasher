use std::time::Duration;

const PATIENCE: Duration = Duration::from_secs(5);

async fn read(query: &str) -> Result<String, String> {
    let response = crate::http()
        .get(format!(
            "{}/v1/extensions/catalog",
            crate::cloud::api_base()
        ))
        .query(&[("q", query)])
        .timeout(PATIENCE)
        .send()
        .await
        .map_err(|_| "the extension store didn't answer".to_string())?;
    if !response.status().is_success() {
        return Err(format!(
            "the extension store answered HTTP {}",
            response.status().as_u16()
        ));
    }
    response
        .text()
        .await
        .map_err(|_| "the extension store stopped answering".to_string())
}

pub async fn search(query: &str) -> Result<Vec<String>, String> {
    flasher_core::store::found(&read(query).await?)
}
