//! One request to the model endpoint, streamed back as conversation items.
use std::{sync::OnceLock, time::Duration};

use futures_util::StreamExt;
use serde_json::{json, Value};
use tokio::sync::watch;
use verre_agent_api::{AgentError, ItemDraft, Result, SessionEvent};
use verre_proto::{rpc::ErrorCode, ContentBlock, ItemKind, StopReason, TokenUsage};

use crate::{
    store::{self, Settings},
    upstream, ModelSession, Record,
};

/// The endpoint the reader's configuration points at. Accepts a bare base URL as well as a full
/// chat-completions URL, exactly as the reader's own client does.
pub fn endpoint(base_url: &str) -> Result<reqwest::Url> {
    let invalid = || {
        AgentError::new(
            ErrorCode::BadRequest,
            "请填写有效的 HTTP 或 HTTPS 接口地址。",
        )
    };
    let mut url = reqwest::Url::parse(base_url.trim()).map_err(|_| invalid())?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid());
    }
    let path = url.path().trim_end_matches('/');
    let path = if path.ends_with("/chat/completions") {
        path.into()
    } else {
        format!("{path}/chat/completions")
    };
    url.set_path(&path);
    Ok(url)
}

/// A short conversation title taken from the first prompt.
pub fn title(content: &[ContentBlock]) -> String {
    let text = content
        .iter()
        .find_map(|block| match block {
            ContentBlock::Text { text } => Some(text.as_str()),
            _ => None,
        })
        .unwrap_or_default();
    // Reader attachments are wrapped in their own element; keep them out of the title.
    let visible = text
        .split("<prt-reader-context")
        .next()
        .unwrap_or(text)
        .trim();
    let line = visible.lines().find(|l| !l.trim().is_empty()).unwrap_or("");
    let title: String = line.trim().chars().take(60).collect();
    if title.is_empty() {
        "新对话".into()
    } else {
        title
    }
}

fn message(role: &str, content: &[ContentBlock]) -> Option<Value> {
    let mut parts = Vec::new();
    for block in content {
        match block {
            ContentBlock::Text { text } if !text.is_empty() => {
                parts.push(json!({ "type": "text", "text": text }));
            }
            ContentBlock::Image {
                mime_type,
                data,
                uri,
            } => {
                let url = match (data, uri) {
                    (Some(data), _) => format!("data:{mime_type};base64,{data}"),
                    (None, Some(uri)) => uri.clone(),
                    _ => continue,
                };
                parts.push(json!({ "type": "image_url", "image_url": { "url": url } }));
            }
            ContentBlock::File { path, name } => {
                let label = name.clone().unwrap_or_else(|| path.clone());
                parts.push(json!({ "type": "text", "text": format!("[file] {label}") }));
            }
            ContentBlock::Text { .. } => {}
        }
    }
    if parts.is_empty() {
        return None;
    }
    // A text-only message stays a plain string, which the widest range of endpoints accepts.
    if parts.iter().all(|part| part["type"] == "text") {
        let text = parts
            .iter()
            .filter_map(|part| part["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n\n");
        return Some(json!({ "role": role, "content": text }));
    }
    Some(json!({ "role": role, "content": parts }))
}

fn has_image(content: &[ContentBlock]) -> bool {
    content
        .iter()
        .any(|block| matches!(block, ContentBlock::Image { .. }))
}

pub(crate) async fn run(
    session: &ModelSession,
    settings: Settings,
    content: Vec<ContentBlock>,
    mut stopped: watch::Receiver<bool>,
) -> Result<()> {
    let id = session.id.clone();
    let stored = session.store.records(&id)?;
    let index = stored
        .iter()
        .filter(|r| matches!(r.kind, ItemKind::UserMessage { .. }))
        .count();
    let turn = store::turn_id(&id, index);

    let user = Record {
        id: format!("{turn}:user"),
        ts: Some(store::now()),
        turn_id: Some(turn.clone()),
        kind: ItemKind::UserMessage {
            content: content.clone(),
        },
    };
    session.store.append(&id, std::slice::from_ref(&user))?;
    session.emit(SessionEvent::Item(user.draft()));
    if index == 0 {
        session.emit(SessionEvent::Title(title(&content)));
    }

    let mut messages = Vec::new();
    for record in &stored {
        match &record.kind {
            ItemKind::UserMessage { content } => {
                if let Some(m) = message("user", content) {
                    messages.push(m);
                }
            }
            ItemKind::AgentMessage { text, .. } if !text.is_empty() => {
                messages.push(json!({ "role": "assistant", "content": text }));
            }
            _ => {}
        }
    }
    messages.push(
        message("user", &content)
            .ok_or_else(|| AgentError::new(ErrorCode::BadRequest, "The message is empty"))?,
    );

    let vision = has_image(&content)
        || stored.iter().any(|r| match &r.kind {
            ItemKind::UserMessage { content } => has_image(content),
            _ => false,
        });
    let mut body = json!({
        "model": settings.model_for(vision),
        "messages": messages,
        "stream": true,
    });
    if let Some(t) = settings.temperature {
        body["temperature"] = json!(t);
    }

    let item_id = format!("{turn}:message");
    session.emit(SessionEvent::Item(ItemDraft {
        id: item_id.clone(),
        ts: Some(store::now()),
        turn_id: Some(turn.clone()),
        kind: ItemKind::AgentMessage {
            text: String::new(),
            streaming: true,
        },
    }));

    session.emit(SessionEvent::Model(Some(
        settings.model_for(vision).to_owned(),
    )));
    let mut text = String::new();
    let outcome = tokio::select! {
        biased;
        _ = stopped.wait_for(|cancelled| *cancelled) => Ok((None, StopReason::Cancelled)),
        result = complete(&settings, &body, |delta| {
            text.push_str(delta);
            session.emit(SessionEvent::TextDelta { item_id: item_id.clone(), delta: delta.into() });
        }) => result,
    };
    let (usage, stop, failure) = match outcome {
        Ok((usage, StopReason::EndTurn)) if text.trim().is_empty() => (
            usage,
            StopReason::Error,
            Some(upstream("模型没有返回内容，请重试。")),
        ),
        Ok((usage, stop)) => (usage, stop, None),
        Err(error) => (None, StopReason::Error, Some(error)),
    };

    let answer = Record {
        id: item_id,
        ts: Some(store::now()),
        turn_id: Some(turn.clone()),
        kind: ItemKind::AgentMessage {
            text,
            streaming: false,
        },
    };
    let end = Record {
        id: format!("{turn}:end"),
        ts: Some(store::now()),
        turn_id: Some(turn.clone()),
        kind: ItemKind::TurnEnd {
            stop_reason: stop,
            usage: usage.clone(),
            duration_ms: None,
        },
    };
    let mut records = vec![answer];
    if let Some(error) = failure {
        records.push(Record::failure(&turn, error));
    }
    records.push(end);
    session.store.append(&id, &records)?;
    for record in records {
        session.emit(SessionEvent::Item(record.draft()));
    }
    if let Some(usage) = usage {
        session.emit(SessionEvent::Usage(verre_proto::ThreadUsage {
            last_turn: Some(usage),
            total: None,
            rate_limits: Vec::new(),
        }));
    }
    if stop == StopReason::EndTurn {
        session.emit(SessionEvent::TurnConfirmed {
            end_item_id: format!("{turn}:end"),
        });
    }
    Ok(())
}

async fn complete(
    settings: &Settings,
    body: &Value,
    mut on_text: impl FnMut(&str),
) -> Result<(Option<TokenUsage>, StopReason)> {
    let url = endpoint(&settings.base_url)?;
    static CLIENT: OnceLock<std::result::Result<reqwest::Client, reqwest::Error>> = OnceLock::new();
    let client = CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(10))
                .read_timeout(Duration::from_secs(120))
                .timeout(Duration::from_secs(360))
                .redirect(reqwest::redirect::Policy::none())
                .build()
        })
        .as_ref()
        .map_err(crate::internal)?;
    let mut request = client
        .post(url)
        .header("content-type", "application/json")
        .header("accept", "text/event-stream");
    if !settings.api_key.is_empty() {
        request = request.bearer_auth(&settings.api_key);
    }
    let response = request.json(body).send().await.map_err(network_error)?;
    let status = response.status();
    if !status.is_success() {
        return Err(upstream(format!("模型接口返回 HTTP {}。", status.as_u16())));
    }
    if response
        .headers()
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .is_some_and(|content_type| content_type.contains("application/json"))
    {
        let event: Value = response.json().await.map_err(network_error)?;
        let mut usage = None;
        let stop = read_chunk(&event, &mut on_text, &mut usage)?.unwrap_or(StopReason::EndTurn);
        return Ok((usage, stop));
    }

    let mut stream = response.bytes_stream();
    let mut buffer = Vec::new();
    let mut usage = None;
    let mut stop = None;
    'outer: while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(network_error)?;
        buffer.extend_from_slice(&chunk);
        while let Some(line_end) = buffer.iter().position(|b| *b == b'\n') {
            let line = buffer.drain(..=line_end).collect::<Vec<_>>();
            let line = String::from_utf8_lossy(&line).trim().to_owned();
            let Some(payload) = line.strip_prefix("data:") else {
                continue;
            };
            let payload = payload.trim();
            if payload.is_empty() {
                continue;
            }
            if payload == "[DONE]" {
                stop.get_or_insert(StopReason::EndTurn);
                break 'outer;
            }
            let Ok(event): std::result::Result<Value, _> = serde_json::from_str(payload) else {
                continue;
            };
            if let Some(reason) = read_chunk(&event, &mut on_text, &mut usage)? {
                stop = Some(reason);
            }
        }
    }
    let stop = stop.ok_or_else(|| upstream("模型连接提前中断，请重试。"))?;
    Ok((usage, stop))
}

fn read_chunk(
    event: &Value,
    on_text: &mut impl FnMut(&str),
    usage: &mut Option<TokenUsage>,
) -> Result<Option<StopReason>> {
    if event.get("error").is_some_and(|value| !value.is_null()) {
        return Err(upstream("模型接口报告请求失败，请检查配置后重试。"));
    }
    let choice = &event["choices"][0];
    if let Some(text) = choice["delta"]["content"]
        .as_str()
        .or_else(|| choice["message"]["content"].as_str())
    {
        on_text(text);
    }
    if event["usage"].is_object() {
        *usage = Some(crate::usage(
            event["usage"]["prompt_tokens"].as_u64(),
            event["usage"]["completion_tokens"].as_u64(),
        ));
    }
    Ok(choice["finish_reason"].as_str().map(|reason| match reason {
        "length" => StopReason::MaxTokens,
        "content_filter" => StopReason::Refusal,
        _ => StopReason::EndTurn,
    }))
}

fn network_error(error: reqwest::Error) -> AgentError {
    if error.is_timeout() {
        upstream("连接模型超时，请检查接口地址和网络。")
    } else {
        upstream("模型连接或响应读取失败，请检查接口地址和网络。")
    }
}

pub async fn test_connection(settings: Settings) -> Result<()> {
    if !settings.usable() {
        return Err(AgentError::new(
            ErrorCode::BadRequest,
            "请填写有效的接口地址和模型名称。",
        ));
    }
    let body = json!({
        "model": settings.model,
        "messages": [{"role": "user", "content": "Reply with OK."}],
        "stream": true
    });
    let mut answered = false;
    tokio::time::timeout(
        Duration::from_secs(20),
        complete(&settings, &body, |text| {
            answered |= !text.trim().is_empty();
        }),
    )
    .await
    .map_err(|_| upstream("连接模型超时，请检查接口地址和网络。"))??;
    if !answered {
        return Err(upstream("模型没有返回内容，请检查模型名称。"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_base_and_full_endpoints() {
        assert_eq!(
            endpoint("https://api.example.com/v1").unwrap().as_str(),
            "https://api.example.com/v1/chat/completions"
        );
        assert_eq!(
            endpoint("https://api.example.com/v1/chat/completions/")
                .unwrap()
                .as_str(),
            "https://api.example.com/v1/chat/completions"
        );
        assert!(endpoint("api.example.com").is_err());
        assert!(endpoint("  ").is_err());
    }

    #[test]
    fn titles_ignore_reader_attachments() {
        let content = vec![ContentBlock::Text {
            text: "这道题怎么做\n<prt-reader-context version=\"1\"></prt-reader-context>".into(),
        }];
        assert_eq!(title(&content), "这道题怎么做");
        let only_context = vec![ContentBlock::Text {
            text: "<prt-reader-context version=\"1\"></prt-reader-context>".into(),
        }];
        assert_eq!(title(&only_context), "新对话");
    }

    #[test]
    fn images_become_data_urls_in_a_multipart_message() {
        let content = vec![
            ContentBlock::Text {
                text: "看图".into(),
            },
            ContentBlock::Image {
                mime_type: "image/png".into(),
                data: Some("AAA".into()),
                uri: None,
            },
        ];
        let multipart = message("user", &content).unwrap();
        assert_eq!(multipart["content"][0]["text"], "看图");
        assert_eq!(
            multipart["content"][1]["image_url"]["url"],
            "data:image/png;base64,AAA"
        );
        let text_only = message("user", &content[..1]).unwrap();
        assert_eq!(text_only["content"], "看图");
    }
}
