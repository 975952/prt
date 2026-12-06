//! One request to the model endpoint, streamed back as conversation items.
use std::collections::BTreeMap;

use futures_util::StreamExt;
use serde_json::{json, Value};
use verre_agent_api::{AgentError, ItemDraft, Result, SessionEvent};
use verre_proto::{rpc::ErrorCode, ContentBlock, ItemKind, StopReason, ThreadStatus};

use crate::{
    store::{self, Settings},
    upstream, ModelSession, Record,
};

/// The endpoint the reader's configuration points at. Accepts a bare base URL as well as a full
/// chat-completions URL, exactly as the reader's own client does.
pub fn endpoint(base_url: &str) -> Result<String> {
    let base = base_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err(AgentError::new(
            ErrorCode::BadRequest,
            "No endpoint is configured",
        ));
    }
    let lower = base.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Err(AgentError::new(
            ErrorCode::BadRequest,
            "The endpoint must start with http:// or https://",
        ));
    }
    Ok(if lower.ends_with("/chat/completions") {
        base.to_owned()
    } else {
        format!("{base}/chat/completions")
    })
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
    if parts.len() == 1 && parts[0]["type"] == "text" {
        return Some(json!({ "role": role, "content": parts[0]["text"].clone() }));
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
    _options: BTreeMap<String, String>,
) -> Result<()> {
    let id = session.id.clone();
    let stored = session.store.records(&id).unwrap_or_default();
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
    session.emit(SessionEvent::Item(user.draft()));
    session.store.append(&id, std::slice::from_ref(&user))?;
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
    messages.push(message("user", &content).ok_or_else(|| {
        AgentError::new(ErrorCode::BadRequest, "The message is empty")
    })?);

    let vision = has_image(&content) || stored.iter().any(|r| match &r.kind {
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

    let outcome = stream(session, &settings, &body, &item_id).await;
    let (text, usage, stop) = match outcome {
        Ok(result) => result,
        Err(error) => {
            // The partial answer stays visible and stored, then the failure is reported.
            session.emit(SessionEvent::Item(ItemDraft {
                id: item_id,
                ts: Some(store::now()),
                turn_id: Some(turn.clone()),
                kind: ItemKind::AgentMessage {
                    text: session.partial(),
                    streaming: false,
                },
            }));
            return Err(error);
        }
    };

    let answer = Record {
        id: item_id,
        ts: Some(store::now()),
        turn_id: Some(turn.clone()),
        kind: ItemKind::AgentMessage {
            text: text.clone(),
            streaming: false,
        },
    };
    session.emit(SessionEvent::Item(answer.draft()));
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
    session.emit(SessionEvent::Item(end.draft()));
    if let Some(usage) = usage {
        session.emit(SessionEvent::Usage(verre_proto::ThreadUsage {
            last_turn: Some(usage),
            total: None,
            rate_limits: Vec::new(),
        }));
    }
    session.store.append(&id, &[answer, end])?;
    session.emit(SessionEvent::Status(ThreadStatus::Idle));
    if stop == StopReason::EndTurn {
        session.emit(SessionEvent::TurnConfirmed {
            end_item_id: format!("{turn}:end"),
        });
    }
    Ok(())
}

async fn stream(
    session: &ModelSession,
    settings: &Settings,
    body: &Value,
    item_id: &str,
) -> Result<(String, Option<verre_proto::TokenUsage>, StopReason)> {
    let url = endpoint(&settings.base_url)?;
    let client = reqwest::Client::builder()
        .build()
        .map_err(crate::internal)?;
    let mut request = client
        .post(&url)
        .header("content-type", "application/json")
        .header("accept", "text/event-stream");
    if !settings.api_key.is_empty() {
        request = request.bearer_auth(&settings.api_key);
    }
    session.log_sent(body);
    let response = request.json(body).send().await.map_err(|error| {
        upstream(format!("无法连接模型接口：{}", short(&error.to_string())))
    })?;
    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        return Err(upstream(format!(
            "模型接口返回 {}：{}",
            status.as_u16(),
            short(&detail)
        )));
    }

    let mut stream = response.bytes_stream();
    let mut buffer = Vec::new();
    let mut text = String::new();
    let mut usage = None;
    let mut stop = StopReason::EndTurn;
    'outer: while let Some(chunk) = stream.next().await {
        if session.cancelled() {
            stop = StopReason::Cancelled;
            break;
        }
        let chunk = chunk.map_err(|error| upstream(short(&error.to_string())))?;
        buffer.extend_from_slice(&chunk);
        while let Some(line_end) = buffer.iter().position(|b| *b == b'\n') {
            let line = buffer.drain(..=line_end).collect::<Vec<_>>();
            let line = String::from_utf8_lossy(&line).trim().to_owned();
            let Some(payload) = line.strip_prefix("data:") else { continue };
            let payload = payload.trim();
            if payload.is_empty() {
                continue;
            }
            if payload == "[DONE]" {
                break 'outer;
            }
            let Ok(event): std::result::Result<Value, _> = serde_json::from_str(payload) else {
                continue;
            };
            session.log_received(&event);
            if let Some(error) = event["error"]["message"].as_str() {
                return Err(upstream(short(error)));
            }
            let choice = &event["choices"][0];
            if let Some(delta) = choice["delta"]["content"].as_str() {
                if !delta.is_empty() {
                    text.push_str(delta);
                    session.remember(&text);
                    session.emit(SessionEvent::TextDelta {
                        item_id: item_id.to_owned(),
                        delta: delta.to_owned(),
                    });
                }
            }
            match choice["finish_reason"].as_str() {
                Some("length") => stop = StopReason::MaxTokens,
                Some("content_filter") => stop = StopReason::Refusal,
                _ => {}
            }
            if event["usage"].is_object() {
                usage = Some(crate::usage(
                    event["usage"]["prompt_tokens"].as_u64(),
                    event["usage"]["completion_tokens"].as_u64(),
                ));
            }
        }
    }
    if session.cancelled() {
        stop = StopReason::Cancelled;
    }
    if text.trim().is_empty() && stop == StopReason::EndTurn {
        return Err(upstream("模型没有返回内容，请重试。"));
    }
    Ok((text, usage, stop))
}

/// Upstream errors can carry a whole HTML page. Keep a readable prefix.
fn short(detail: &str) -> String {
    let trimmed = detail.trim();
    let text: String = trimmed.chars().take(300).collect();
    if text.is_empty() {
        "没有返回详细信息".into()
    } else {
        text
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_base_and_full_endpoints() {
        assert_eq!(
            endpoint("https://api.example.com/v1").unwrap(),
            "https://api.example.com/v1/chat/completions"
        );
        assert_eq!(
            endpoint("https://api.example.com/v1/chat/completions/").unwrap(),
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
            ContentBlock::Text { text: "看图".into() },
            ContentBlock::Image {
                mime_type: "image/png".into(),
                data: Some("AAA".into()),
                uri: None,
            },
        ];
        let message = message("user", &content).unwrap();
        assert_eq!(message["content"][0]["text"], "看图");
        assert_eq!(
            message["content"][1]["image_url"]["url"],
            "data:image/png;base64,AAA"
        );
        let text_only = message("user", &content[..1]).unwrap();
        assert_eq!(text_only["content"], "看图");
    }
}
