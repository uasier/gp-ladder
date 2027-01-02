//! DeepSeek Chat Completions：个股分析与评分。

use crate::http;
use crate::settings::AppSettings;
use crate::types::StockRow;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read};
use std::net::ToSocketAddrs;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Duration;

const MAX_SSE_STREAM_BYTES: u64 = 4 * 1024 * 1024;
const MAX_SSE_LINE_BYTES: usize = 256 * 1024;

pub const DEFAULT_BASE_URL: &str = "https://api.deepseek.com";
pub const DEFAULT_MODEL: &str = "deepseek-chat";

pub const DEFAULT_ANALYSIS_PROMPT: &str = r#"你是短线交易研究员，只看未来 1–5 个交易日。请针对【股票名称/代码：______】给出可执行的短线盘面判断。优先使用文末【行情快照】里的连涨天数、涨幅、换手、散户指数、现价；不够的再补公开信息。

写作原则：
- 短线视角：看动能、量价、位置、题材热度、隔日风险，不写长期投资故事。
- 先结论、后证据。每条最多两句话。
- 关键价位和百分比加 **加粗**。
- 事实与观点分开；观点前写「判断：」。
- 查不到写「未查到公开信息」，禁止编造和套话。

必须按下面 Markdown 结构输出，不要增减标题：

## 短线结论
一句话：未来 1–5 日更像追高、持有观察，还是回避。点明最大顾虑。

## 操作要点
- 三条最要紧的短线要点，每条不超过 22 字

## 一、盘面与动能
1. 连涨节奏：连涨天数、累计涨幅、今日涨跌，是加速还是乏力
2. 量能换手：今日换手和成交额是否配合，有无天量见顶迹象
3. 散户情绪：散户指数方向，更像主力吸筹还是散户接盘

## 二、位置与博弈
4. 支撑压力：给出 1–2 个短线关键价位及依据
5. 板块效应：所属行业是否当周热点，有没有领涨龙
6. 短线筹码：龙虎榜、明显减持或砸盘风险（没有就写未查到）

## 三、催化与持续性
7. 近端催化：1–2 周内有无消息、政策、事件
8. 炒作阶段：新启动、主升，还是尾声

## 四、隔日风险
9. 追高回撤：连涨后可能的回撤空间
10. 流动性：换手是否过高、是否容易砸盘或跌停
11. 突发扰动：停牌、立案、异常波动公告

## 操作计划
- 买点：
- 止损：
- 目标：
- 不宜做：

## 短线风险提示
- 最需要警惕的 2–3 个点，短句"#;

pub const DEFAULT_SCORE_PROMPT: &str = r#"你是短线交易评分模型。请只根据下面这份短线要点，对【{name} / {code}】打 0–100 分。分数代表「未来 1–5 日的短线可操作性」，不是长期投资价值。

规则：
- 先看隔日硬伤（立案、停牌、跌停风险），再看量价是否配合，最后看位置和题材热度。
- 连涨过热、天量、散户大幅流入、明显追高，分数应低于 60。
- 有立案、停牌、异常波动监管等硬伤，分数必须低于 40。
- 量价健康、有支撑、板块仍热，可以给 70 以上。
- reason 只写最关键的一句，不超过 28 字。

只输出 JSON：
{"score": 0, "label": "不宜追高|谨慎参与|可关注|短线活跃", "reason": "一句理由"}

短线要点：
{analysis}"#;

pub const DEFAULT_JJZT_ANALYSIS_PROMPT: &str = r#"你是短线研究员。标的是【股票名称/代码：______】：昨天涨停，今天集合竞价结束后红盘，涨幅落在 2%–8%。请判断「昨强今不追高、能否弱转强」。优先使用文末【行情快照】里的今开涨幅、今日涨跌幅、昨连板、换手、散户指数、现价。

写作原则：
- 只看竞价后到午前的承接，不写年报故事。
- 先结论后证据，每条最多两句话。关键价位和百分比加 **加粗**。
- 查不到写「未查到公开信息」，禁止编造。

必须按下面 Markdown 结构输出：

## 短线结论
一句话：2%–8% 红盘是健康高开还是冲高乏力，今天更像弱转强还是诱多。

## 操作要点
- 三条，每条不超过 22 字

## 一、竞价与高开
1. 今开涨幅：是否落在 2%–8%，偏下限还是上限
2. 红盘质量：开盘后有没有立刻回落变绿
3. 量能：换手和成交是否够承接昨日涨停

## 二、昨日连板与情绪
4. 昨连板：首板还是高位，今日溢价是否匹配
5. 散户方向：更像资金回流还是散户接力
6. 板块：同板块昨日涨停今天是否一起红

## 三、日内博弈
7. 回踩买点：高开后回踩今开/均价是否可做
8. 冲高风险：靠近 8% 后是否容易回吐

## 操作计划
- 买点：
- 止损：
- 目标：
- 不宜做：

## 短线风险提示
- 2–3 个最要紧的点"#;

pub const DEFAULT_JJZT_SCORE_PROMPT: &str = r#"你是「昨涨停、今开 2%–8% 红盘」评分模型。请只根据下面要点，对【{name} / {code}】打 0–100 分。分数代表今天弱转强的可操作性。

规则：
- 今开 3%–6%、量能承接好、低位首板次日，可以 70 以上。
- 今开靠近 8%、高位连板次日、散户大幅流入，低于 60。
- 开盘后迅速回落、量能萎缩，低于 50。
- reason 不超过 28 字。

只输出 JSON：
{"score": 0, "label": "不宜追高|谨慎参与|可关注|短线活跃", "reason": "一句理由"}

要点：
{analysis}"#;

pub const DEFAULT_ZT_ANALYSIS_PROMPT: &str = r#"你是涨停板短线研究员，只看次日溢价与连板接力（未来 1–3 个交易日）。请针对【股票名称/代码：______】给出涨停板复盘与接力博弈判断。优先使用文末【行情快照】里的连板天数、封板资金、首次封板时间、最后封板时间、炸板次数、今日换手率、散户指数、现价；不够的再补公开题材信息。

写作原则：
- 聚焦超短打板与连板接力博弈：看连板梯队地位、封板硬度、炸板回封成色、次日开盘预期。不写长期投资故事。
- 先结论、后证据。每条最多两句话。关键价位、时间点和百分比加 **加粗**。
- 查不到写「未查到公开信息」，禁止编造。

必须按下面 Markdown 结构输出，不要增减标题：

## 短线结论
一句话：该板属于核心强势板、跟风板还是勉强烂板，次日更可能高溢价连板、冲高获利了结还是低开防砸。

## 操作要点
- 三条最要紧的接力要点，每条不超过 22 字

## 一、板型与封单质量
1. 连板身位：是首板启动、中位接力还是空间高标，在所属题材中是否领涨龙头
2. 封板硬度：首次封板时间早晚（早盘秒板还是尾盘偷袭），封板资金额与流通市值比例
3. 炸板博弈：有无炸板、炸板次数，回封是否果断放量

## 二、板块共振与情绪周期
4. 板块效应：同题材涨停梯队数量，是否有首板助攻和小弟跟随
5. 散户情绪：散户指数是主力净流出散户接盘，还是主力资金强势主导

## 三、次日预案与博弈
6. 竞价开盘预期：次日健康开盘区间（一字、高开还是平开）及量能要求
7. 分歧接力点：若盘中开板回踩，何种承接可以考虑接力

## 操作计划
- 买点：
- 止损：
- 目标：
- 不宜做：

## 短线风险提示
- 最需要警惕的 2–3 个点（例如特停监管、中位股核按钮、炸板大面等），短句"#;

pub const DEFAULT_ZT_SCORE_PROMPT: &str = r#"你是「涨停连板接力」评分模型。请只根据下面涨停板分析要点，对【{name} / {code}】打 0–100 分。分数代表「次日连板接力与溢价的可操作性」，不是长期投资价值。

规则：
- 早盘快速封死、大额封单、题材总龙头、零炸板，可给 75–95 分。
- 多次炸板、尾盘勉强封死、中位跟风杂毛、散户大幅接盘，应低于 60 分。
- 有停牌核查风险、立案雷点、跌停砸盘先例，必须低于 40 分。
- reason 只写最关键的一句，不超过 28 字。

只输出 JSON：
{"score": 0, "label": "不宜接力|谨慎参与|可关注|强势连板", "reason": "一句理由"}

涨停要点：
{analysis}"#;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzeRequest {
    pub code: String,
    pub name: String,
    #[serde(default)]
    pub facts: StockRow,
    #[serde(default)]
    pub scene: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzeResult {
    pub code: String,
    pub name: String,
    pub analysis: String,
    pub score: Option<u8>,
    pub score_label: Option<String>,
    pub score_reason: Option<String>,
    pub model: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScoreCard {
    pub score: Option<u8>,
    pub label: Option<String>,
    pub reason: Option<String>,
}

pub fn stock_label(name: &str, code: &str) -> String {
    let name = name.trim();
    let code = code.trim();
    if name.is_empty() {
        code.to_string()
    } else if code.is_empty() {
        name.to_string()
    } else {
        format!("{name} / {code}")
    }
}

pub fn fill_stock_prompt(template: &str, name: &str, code: &str) -> String {
    let label = stock_label(name, code);
    let trimmed = template.trim();
    let source = if trimmed.is_empty() {
        DEFAULT_ANALYSIS_PROMPT
    } else {
        trimmed
    };
    let name_trimmed = name.trim();
    let code_trimmed = code.trim();
    let mut out = source
        .replace("{name}", name_trimmed)
        .replace("{code}", code_trimmed)
        .replace("{stock}", &label);
    if out.contains("【股票名称/代码：______】") {
        out = out.replace(
            "【股票名称/代码：______】",
            &format!("【股票名称/代码：{label}】"),
        );
    } else if out.contains("______") {
        out = out.replacen("______", &label, 1);
    } else {
        let has_name = !name_trimmed.is_empty() && out.contains(name_trimmed);
        let has_code = !code_trimmed.is_empty() && out.contains(code_trimmed);
        if !has_name && !has_code {
            out = format!("股票名称/代码：{label}\n\n{out}");
        }
    }
    out
}

pub fn fill_score_prompt(template: &str, name: &str, code: &str, analysis: &str) -> String {
    let trimmed = template.trim();
    let source = if trimmed.is_empty() {
        DEFAULT_SCORE_PROMPT
    } else {
        trimmed
    };
    fill_stock_prompt(source, name, code).replace("{analysis}", analysis)
}

pub fn append_facts(prompt: &str, facts: &StockRow) -> String {
    if facts.is_empty() {
        return prompt.to_string();
    }
    let mut lines = vec!["【行情快照（软件内抓取，供对照，不替代公告）】".to_string()];
    for (key, value) in facts {
        let value = value.trim();
        if value.is_empty() {
            continue;
        }
        lines.push(format!("{key}：{value}"));
    }
    format!("{prompt}\n\n{}", lines.join("\n"))
}

pub fn parse_score_payload(text: &str) -> ScoreCard {
    let trimmed = text.trim();
    let json_slice = extract_json_object_matching(trimmed, |v| v.get("score").is_some())
        .unwrap_or(trimmed);
    if let Ok(value) = serde_json::from_str::<Value>(json_slice) {
        return score_from_value(&value);
    }
    let score = RegexScore::find(trimmed);
    ScoreCard {
        score,
        label: None,
        reason: if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.chars().take(120).collect())
        },
    }
}

pub(crate) fn extract_json_object_matching(
    text: &str,
    pred: impl Fn(&Value) -> bool,
) -> Option<&str> {
    let mut fallback: Option<&str> = None;
    // 优先提取 ```json ... ``` 或 ``` ... ``` 代码块里的 JSON 对象（兼容单行围栏）
    let mut rest = text;
    while let Some(fence_pos) = rest.find("```") {
        let after = &rest[fence_pos + 3..];
        let Some(end_fence) = after.find("```") else {
            break;
        };
        let raw_block = &after[..end_fence];
        let block = if let Some(nl) = raw_block.find('\n') {
            raw_block[nl + 1..].trim()
        } else {
            raw_block.trim()
        };
        if let Some(matched) = scan_balanced_json(block, &pred) {
            return Some(matched);
        } else if fallback.is_none() {
            fallback = find_first_balanced_json(block);
        }
        rest = &after[end_fence + 3..];
    }
    if let Some(matched) = scan_balanced_json(text, &pred) {
        return Some(matched);
    }
    if fallback.is_some() {
        return fallback;
    }
    if let Some(obj) = find_first_balanced_json(text) {
        return Some(obj);
    }
    let start = text.find('{')?;
    let end = text.rfind('}')?;
    if end <= start {
        return None;
    }
    Some(&text[start..=end])
}

fn find_first_balanced_json(text: &str) -> Option<&str> {
    scan_balanced_json(text, &|_| true)
}

/// 单遍线性扫描平衡 `{...}` JSON 对象，避免 O(N²) 回退。
fn scan_balanced_json<'a>(
    text: &'a str,
    pred: &impl Fn(&Value) -> bool,
) -> Option<&'a str> {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'{' {
            let start = i;
            let mut depth = 0usize;
            let mut in_string = false;
            let mut escaped = false;
            let mut j = i;
            let mut closed_at = None;
            while j < bytes.len() {
                let b = bytes[j];
                if in_string {
                    if escaped {
                        escaped = false;
                    } else if b == b'\\' {
                        escaped = true;
                    } else if b == b'"' {
                        in_string = false;
                    }
                } else {
                    match b {
                        b'"' => in_string = true,
                        b'{' => depth += 1,
                        b'}' => {
                            depth = depth.saturating_sub(1);
                            if depth == 0 {
                                closed_at = Some(j);
                                break;
                            }
                        }
                        _ => {}
                    }
                }
                j += 1;
            }
            if let Some(end) = closed_at {
                let candidate = &text[start..=end];
                if let Ok(parsed) = serde_json::from_str::<Value>(candidate) {
                    if pred(&parsed) {
                        return Some(candidate);
                    }
                    i = end + 1;
                    continue;
                }
                // 外层 `{...}` 非合法 JSON（如中文文本中套 JSON），推进到下一个字节继续找内层
            } else {
                // 未闭合的 `{` 到文末，后续内层仍可能闭合，但跳到下一 `{`
                if let Some(rel) = text[start + 1..].find('{') {
                    i = start + 1 + rel;
                    continue;
                }
                break;
            }
        }
        i += 1;
    }
    None
}

fn score_from_value(value: &Value) -> ScoreCard {
    let score = value
        .get("score")
        .and_then(|v| {
            v.as_u64()
                .or_else(|| {
                    v.as_f64()
                        .filter(|n| n.is_finite() && *n >= 0.0)
                        .map(|n| n.round() as u64)
                })
                .or_else(|| {
                    v.as_str()
                        .and_then(|s| s.trim().parse::<f64>().ok())
                        .filter(|n| n.is_finite() && *n >= 0.0)
                        .map(|n| n.round() as u64)
                })
        })
        .map(|n| n.min(100) as u8);
    let label = value
        .get("label")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let reason = value
        .get("reason")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    ScoreCard {
        score,
        label,
        reason,
    }
}

struct RegexScore;
impl RegexScore {
    fn find(text: &str) -> Option<u8> {
        static RE: OnceLock<Regex> = OnceLock::new();
        let re = RE.get_or_init(|| {
            Regex::new(r"(?:[Ss][Cc][Oo][Rr][Ee]|评分)[ \t\r\n\u{3000}]*[:：]?[ \t\r\n\u{3000}]*([0-9]{1,3})")
                .expect("score regex")
        });
        let cap = re.captures(text)?;
        cap.get(1)?
            .as_str()
            .parse::<u16>()
            .ok()
            .map(|n| n.min(100) as u8)
    }
}

const INLINE_SCORE_OPEN: &str = "<!--GP_SCORE:";
const INLINE_SCORE_CLOSE: &str = "-->";

fn inline_score_instruction(scene: &str) -> &'static str {
    let labels = match scene.trim().to_ascii_lowercase().as_str() {
        "zt" => "不宜接力|谨慎参与|可关注|强势连板",
        _ => "不宜追高|谨慎参与|可关注|短线活跃",
    };
    if labels.contains("连板") {
        "\n\n在完成以上全部 Markdown 研判后，请另起最后一行严格按以下格式输出单行短线评分（禁止夹杂在其他段落中）：\n<!--GP_SCORE:{\"score\": 0, \"label\": \"不宜接力|谨慎参与|可关注|强势连板\", \"reason\": \"不超过28字的一句核心理由\"}-->"
    } else {
        "\n\n在完成以上全部 Markdown 研判后，请另起最后一行严格按以下格式输出单行短线评分（禁止夹杂在其他段落中）：\n<!--GP_SCORE:{\"score\": 0, \"label\": \"不宜追高|谨慎参与|可关注|短线活跃\", \"reason\": \"不超过28字的一句核心理由\"}-->"
    }
}

/// 从单次合并输出中提取末尾 `<!--GP_SCORE:{...}-->` 并返回干净的正文与评分卡。
pub fn extract_inline_score(raw: &str) -> (String, Option<ScoreCard>) {
    let Some(start) = raw.rfind(INLINE_SCORE_OPEN) else {
        return (raw.trim_end().to_string(), None);
    };
    let after = &raw[start + INLINE_SCORE_OPEN.len()..];
    let (json_part, tail_after) = if let Some(close_rel) = after.find(INLINE_SCORE_CLOSE) {
        (&after[..close_rel], &after[close_rel + INLINE_SCORE_CLOSE.len()..])
    } else {
        (after, "")
    };
    let card = parse_score_payload(json_part);
    let mut cleaned = String::with_capacity(raw.len());
    cleaned.push_str(raw[..start].trim_end());
    let trailing = tail_after.trim();
    if !trailing.is_empty() {
        if !cleaned.is_empty() {
            cleaned.push('\n');
        }
        cleaned.push_str(trailing);
    }
    if card.score.is_some() {
        (cleaned, Some(card))
    } else {
        (cleaned, None)
    }
}

#[derive(Debug, PartialEq, Eq)]
enum SseLine {
    Delta(String),
    Done,
    Error(String),
    Ignore,
}

/// 解析一条 OpenAI 兼容 SSE `data:` 行，区分正文增量、流内错误与结束标记。
fn parse_sse_line(line: &str) -> SseLine {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with(':') {
        return SseLine::Ignore;
    }
    let Some(data) = trimmed.strip_prefix("data:") else {
        return SseLine::Ignore;
    };
    let payload_str = data.trim();
    if payload_str.is_empty() {
        return SseLine::Ignore;
    }
    if payload_str == "[DONE]" {
        return SseLine::Done;
    }
    let Ok(val) = serde_json::from_str::<Value>(payload_str) else {
        return SseLine::Ignore;
    };
    if let Some(err_obj) = val.get("error").filter(|v| !v.is_null()) {
        let msg = err_obj
            .get("message")
            .and_then(Value::as_str)
            .or_else(|| err_obj.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("上游模型返回流式错误");
        return SseLine::Error(msg.to_string());
    }
    if let Some(content) = val
        .pointer("/choices/0/delta/content")
        .and_then(|v| match v {
            Value::String(s) if !s.is_empty() => Some(s.clone()),
            Value::Array(_) => extract_text_value(v),
            _ => None,
        })
    {
        return SseLine::Delta(content);
    }
    SseLine::Ignore
}

#[cfg_attr(not(feature = "desktop"), allow(dead_code))]
pub fn analyze_stock(settings: &AppSettings, req: AnalyzeRequest) -> Result<AnalyzeResult, String> {
    let cancel = AtomicBool::new(false);
    analyze_stock_stream(settings, req, &cancel, |_| {})
}

/// 流式输出过滤器：在 `use_inline_score` 模式下拦截尾部 `<!--GP_SCORE:...-->` 标记（含跨块拆分的 `<!--` 前缀），避免前端实时输出原始 HTML 注释。
struct StreamingScoreTagFilter {
    buf: String,
    suppressed: bool,
}

impl StreamingScoreTagFilter {
    const MARKER: &'static str = "<!--GP_SCORE";

    fn new() -> Self {
        Self {
            buf: String::new(),
            suppressed: false,
        }
    }

    fn push(&mut self, delta: &str, on_delta: &mut impl FnMut(&str)) {
        if self.suppressed || delta.is_empty() {
            return;
        }
        self.buf.push_str(delta);
        if let Some(pos) = self.buf.find(Self::MARKER) {
            if pos > 0 {
                on_delta(&self.buf[..pos]);
            }
            self.buf.clear();
            self.suppressed = true;
            return;
        }
        // 检查缓冲区末尾是否存在 MARKER 的真前缀，保留该前缀等待后续分片确认，其余安全前段立即透传。
        let max_prefix = (Self::MARKER.len() - 1).min(self.buf.len());
        let mut hold = 0usize;
        for len in (1..=max_prefix).rev() {
            let start = self.buf.len() - len;
            if self.buf.is_char_boundary(start) && Self::MARKER.starts_with(&self.buf[start..]) {
                hold = len;
                break;
            }
        }
        let flush_len = self.buf.len() - hold;
        if flush_len > 0 {
            on_delta(&self.buf[..flush_len]);
            self.buf.drain(..flush_len);
        }
    }

    fn finish(&mut self, on_delta: &mut impl FnMut(&str)) {
        if !self.suppressed && !self.buf.is_empty() {
            on_delta(&self.buf);
            self.buf.clear();
        }
    }
}

pub fn analyze_stock_stream(
    settings: &AppSettings,
    req: AnalyzeRequest,
    cancel: &AtomicBool,
    mut on_delta: impl FnMut(&str),
) -> Result<AnalyzeResult, String> {
    if cancel.load(Ordering::SeqCst) {
        return Err("已取消分析".into());
    }
    let base = if settings.deepseek_base_url.trim().is_empty() {
        DEFAULT_BASE_URL.to_string()
    } else {
        settings.deepseek_base_url.trim().trim_end_matches('/').to_string()
    };
    let key = settings.deepseek_api_key.trim();
    if key.is_empty() && !is_loopback_base_url(&base) {
        return Err("请先在设置中填写 DeepSeek API Key".into());
    }
    let code = req.code.trim().to_string();
    let name = req.name.trim().to_string();
    if code.is_empty() && name.is_empty() {
        return Err("缺少股票代码或名称".into());
    }
    let model = if settings.deepseek_model.trim().is_empty() {
        DEFAULT_MODEL.to_string()
    } else {
        settings.deepseek_model.trim().to_string()
    };

    let scene_key = req.scene.trim().to_ascii_lowercase();
    let (analysis_template, score_template, use_inline_score) = match scene_key.as_str() {
        "jjzt" => {
            let a = settings
                .jjzt_analysis_prompt
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(DEFAULT_JJZT_ANALYSIS_PROMPT);
            let custom_s = settings
                .jjzt_score_prompt
                .as_deref()
                .filter(|s| !s.trim().is_empty());
            let is_default_score =
                custom_s.is_none_or(|s| s.trim() == DEFAULT_JJZT_SCORE_PROMPT.trim());
            (a, custom_s.unwrap_or(DEFAULT_JJZT_SCORE_PROMPT), is_default_score)
        }
        "zt" => {
            let a = settings
                .zt_analysis_prompt
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(DEFAULT_ZT_ANALYSIS_PROMPT);
            let custom_s = settings
                .zt_score_prompt
                .as_deref()
                .filter(|s| !s.trim().is_empty());
            let is_default_score =
                custom_s.is_none_or(|s| s.trim() == DEFAULT_ZT_SCORE_PROMPT.trim());
            (a, custom_s.unwrap_or(DEFAULT_ZT_SCORE_PROMPT), is_default_score)
        }
        _ => {
            let a = if settings.analysis_prompt.trim().is_empty() {
                DEFAULT_ANALYSIS_PROMPT
            } else {
                settings.analysis_prompt.as_str()
            };
            let is_default_score = settings.score_prompt.trim().is_empty()
                || settings.score_prompt.trim() == DEFAULT_SCORE_PROMPT.trim();
            let s = if settings.score_prompt.trim().is_empty() {
                DEFAULT_SCORE_PROMPT
            } else {
                settings.score_prompt.as_str()
            };
            (a, s, is_default_score)
        }
    };
    let mut analysis_user = append_facts(&fill_stock_prompt(analysis_template, &name, &code), &req.facts);
    if use_inline_score {
        analysis_user.push_str(inline_score_instruction(&scene_key));
    }
    crate::applog::info(
        "deepseek",
        format!("开始流式分析 {name} {code} scene={}", req.scene),
    );
    let mut tag_filter = use_inline_score.then(StreamingScoreTagFilter::new);
    let mut filtered_delta = |delta: &str| {
        if let Some(filter) = tag_filter.as_mut() {
            filter.push(delta, &mut on_delta);
        } else {
            on_delta(delta);
        }
    };
    let raw_analysis = chat_completion_stream(
        &base,
        key,
        &model,
        "你是短线交易助手。只看未来1–5个交易日，用短句，先结论后证据。没有公开来源就写“未查到公开信息”。禁止编造，禁止长段落和长期基本面故事。",
        &analysis_user,
        Duration::from_secs(180),
        cancel,
        &mut filtered_delta,
    )?;
    if let Some(mut filter) = tag_filter {
        filter.finish(&mut on_delta);
    }
    if cancel.load(Ordering::SeqCst) {
        return Err("已取消分析".into());
    }
    let (analysis, inline_card) = if use_inline_score {
        extract_inline_score(&raw_analysis)
    } else {
        (raw_analysis, None)
    };
    let card = if let Some(parsed) = inline_card {
        parsed
    } else {
        let score_user = fill_score_prompt(score_template, &name, &code, &analysis);
        let score_raw = match chat_completion_json(
            &base,
            key,
            &model,
            "你是严格的短线交易评分器。只输出合法 JSON 对象，字段包含 score、label、reason，禁止额外解释或 Markdown 包装。",
            &score_user,
            Duration::from_secs(60),
            Some(cancel),
        ) {
            Ok(raw) => raw,
            Err(err) if err == "已取消分析" => return Err(err),
            Err(err) => {
                crate::applog::warn("deepseek", format!("评分调用失败 {code}: {err}"));
                String::new()
            }
        };
        parse_score_payload(&score_raw)
    };
    crate::applog::info(
        "deepseek",
        format!(
            "分析完成 {code}  score={}",
            card.score.map(|s| s.to_string()).unwrap_or_else(|| "-".into())
        ),
    );
    Ok(AnalyzeResult {
        code,
        name,
        analysis,
        score: card.score,
        score_label: card.label,
        score_reason: card.reason,
        model,
    })
}

fn is_private_or_local_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            let o = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                // 0.0.0.0/8 ("this network")
                || o[0] == 0
                // CGNAT 100.64.0.0/10
                || (o[0] == 100 && (o[1] & 0b1100_0000) == 0b0100_0000)
                // IETF protocol assignments 192.0.0.0/24 & TEST-NET-1 192.0.2.0/24
                || (o[0] == 192 && o[1] == 0 && (o[2] == 0 || o[2] == 2))
                // Benchmarking 198.18.0.0/15
                || (o[0] == 198 && (o[1] & 0xfe) == 18)
                // TEST-NET-2 198.51.100.0/24
                || (o[0] == 198 && o[1] == 51 && o[2] == 100)
                // TEST-NET-3 203.0.113.0/24
                || (o[0] == 203 && o[1] == 0 && o[2] == 113)
                // Reserved/Future 240.0.0.0/4
                || o[0] >= 240
        }
        std::net::IpAddr::V6(v6) => {
            let s = v6.segments();
            if v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                // Unique local fc00::/7, link-local fe80::/10, deprecated site-local fec0::/10
                || (s[0] & 0xfe00) == 0xfc00
                || (s[0] & 0xffc0) == 0xfe80
                || (s[0] & 0xffc0) == 0xfec0
                // Discard-only 100::/64
                || (s[0] == 0x0100 && s[1] == 0 && s[2] == 0 && s[3] == 0)
                // Documentation 2001:db8::/32
                || (s[0] == 0x2001 && s[1] == 0x0db8)
                // Teredo 2001:0000::/32
                || (s[0] == 0x2001 && s[1] == 0)
                // Local-use NAT64 64:ff9b:1::/48
                || (s[0] == 0x0064 && s[1] == 0xff9b && s[2] == 1)
            {
                return true;
            }
            // IPv4-mapped (::ffff:a.b.c.d) & deprecated IPv4-compatible (::a.b.c.d)
            if let Some(v4) = v6.to_ipv4_mapped().or_else(|| v6.to_ipv4()) {
                return is_private_or_local_ip(std::net::IpAddr::V4(v4));
            }
            // Well-known NAT64 64:ff9b::/96 (embedded IPv4 in low 32 bits)
            if s[0] == 0x0064 && s[1] == 0xff9b && s[2] == 0 && s[3] == 0 && s[4] == 0 && s[5] == 0
            {
                let v4 = std::net::Ipv4Addr::new(
                    (s[6] >> 8) as u8,
                    (s[6] & 0xff) as u8,
                    (s[7] >> 8) as u8,
                    (s[7] & 0xff) as u8,
                );
                return is_private_or_local_ip(std::net::IpAddr::V4(v4));
            }
            // 6to4 2002::/16 (embedded IPv4 in bits 16..48)
            if s[0] == 0x2002 {
                let v4 = std::net::Ipv4Addr::new(
                    (s[1] >> 8) as u8,
                    (s[1] & 0xff) as u8,
                    (s[2] >> 8) as u8,
                    (s[2] & 0xff) as u8,
                );
                return is_private_or_local_ip(std::net::IpAddr::V4(v4));
            }
            false
        }
    }
}

pub(crate) fn is_loopback_base_url(base: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(base) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let h = host.trim_matches(['[', ']']).to_ascii_lowercase();
    if h == "localhost" || h.ends_with(".localhost") {
        return true;
    }
    h.parse::<std::net::IpAddr>()
        .is_ok_and(|ip| ip.is_loopback())
}

fn allow_local_llm_in_web() -> bool {
    std::env::var("GP_ALLOW_LOCAL_LLM")
        .ok()
        .is_some_and(|v| matches!(v.trim(), "1" | "true" | "TRUE" | "yes"))
}

pub(crate) fn validate_base_url(base: &str) -> Result<(), String> {
    if base.chars().any(|ch| ch.is_control() || ch.is_whitespace()) {
        return Err("DeepSeek Base URL 必须以 http:// 或 https:// 开头".into());
    }
    let after_scheme = base
        .strip_prefix("https://")
        .or_else(|| base.strip_prefix("http://"));
    if after_scheme.is_none_or(|rest| rest.is_empty() || rest.starts_with('/')) {
        return Err("DeepSeek Base URL 必须以 http:// 或 https:// 开头并包含主机名".into());
    }
    let parsed = reqwest::Url::parse(base)
        .map_err(|_| "DeepSeek Base URL 格式无效".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("DeepSeek Base URL 必须以 http:// 或 https:// 开头".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("DeepSeek Base URL 不能包含凭据信息".into());
    }
    let Some(raw_host) = parsed.host_str().filter(|h| !h.is_empty()) else {
        return Err("DeepSeek Base URL 缺少主机名".into());
    };
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err("DeepSeek Base URL 不能包含查询参数或片段".into());
    }
    let host = raw_host.trim_matches(['[', ']']).to_ascii_lowercase();
    let is_local_host = host == "localhost" || host.ends_with(".localhost");
    let ip_opt = host.parse::<std::net::IpAddr>().ok();
    let is_private = is_local_host || ip_opt.is_some_and(is_private_or_local_ip);
    // Web 模式下默认禁止指向内网/本机/云元数据 IP 与明文 HTTP，防 SSRF
    if cfg!(feature = "web") && !allow_local_llm_in_web() {
        if parsed.scheme() != "https" {
            return Err("Web 模式下 API 接口地址必须使用 HTTPS（如需本地模型请设置 GP_ALLOW_LOCAL_LLM=1）".into());
        }
        if is_private {
            return Err("Web 模式下禁止将 API 地址指向本机或内网地址".into());
        }
    } else if parsed.scheme() == "http" && !is_private {
        // 桌面端仅允许本机/内网明文 HTTP（如 Ollama / LM Studio），公网必须 HTTPS
        return Err("公网 API 接口地址请使用 HTTPS（仅本机/局域网模型允许 HTTP）".into());
    }
    Ok(())
}

fn retry_delay_from_headers(response: &reqwest::blocking::Response) -> Duration {
    if let Some(val) = response
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok())
    {
        return Duration::from_secs(val.clamp(1, 5));
    }
    Duration::from_millis(1500)
}

pub(crate) fn is_reasoning_model(model: &str) -> bool {
    let m = model.trim().to_ascii_lowercase();
    m.contains("reasoner")
        || m.starts_with("o1")
        || m.starts_with("o3")
        || m.starts_with("o4")
        || m.contains("qwq")
        || m.ends_with("-r1")
        || m.contains("-r1-")
}

fn build_chat_body(
    model: &str,
    system_content: &str,
    user_content: &str,
    json_mode: bool,
    stream: bool,
) -> Value {
    let reasoning = is_reasoning_model(model);
    let messages = if reasoning {
        // 部分推理模型不接受独立 system 角色或要求合入 user 提示
        let combined = if system_content.trim().is_empty() {
            user_content.to_string()
        } else {
            format!("{system_content}\n\n{user_content}")
        };
        json!([{"role": "user", "content": combined}])
    } else {
        json!([
            {"role": "system", "content": system_content},
            {"role": "user", "content": user_content}
        ])
    };
    let mut obj = serde_json::Map::new();
    obj.insert("model".into(), Value::String(model.to_string()));
    obj.insert("messages".into(), messages);
    if stream {
        obj.insert("stream".into(), Value::Bool(true));
    }
    if !reasoning {
        obj.insert("temperature".into(), json!(0.2));
        if json_mode {
            obj.insert("response_format".into(), json!({ "type": "json_object" }));
        }
    }
    Value::Object(obj)
}

#[cfg(feature = "web")]
struct SafeWebDnsResolver;

#[cfg(feature = "web")]
impl reqwest::dns::Resolve for SafeWebDnsResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let host = name.as_str().to_string();
        Box::pin(async move {
            let block_private = !allow_local_llm_in_web();
            let addrs = tokio::task::spawn_blocking(move || {
                (host.as_str(), 0)
                    .to_socket_addrs()
                    .map(|iter| iter.collect::<Vec<_>>())
            })
            .await
            .map_err(|e| -> Box<dyn std::error::Error + Send + Sync> {
                Box::new(std::io::Error::other(format!("域名解析调度异常: {e}")))
            })?
            .map_err(|e| -> Box<dyn std::error::Error + Send + Sync> {
                Box::new(std::io::Error::other(format!("无法解析模型接口域名: {e}")))
            })?;
            if addrs.is_empty() {
                let err: Box<dyn std::error::Error + Send + Sync> = Box::new(std::io::Error::new(
                    std::io::ErrorKind::NotFound,
                    "模型接口域名未解析到有效 IP 地址",
                ));
                return Err(err);
            }
            if block_private && addrs.iter().any(|a| is_private_or_local_ip(a.ip())) {
                let err: Box<dyn std::error::Error + Send + Sync> = Box::new(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "Web 模式下目标域名解析到了本机或内网地址，已拦截",
                ));
                return Err(err);
            }
            let iter: reqwest::dns::Addrs = Box::new(addrs.into_iter());
            Ok(iter)
        })
    }
}

/// 为 LLM 请求构建禁用重定向的专用客户端；Web 模式下同时绑定防 DNS 重绑定解析器并禁用环境变量代理绕过。
fn llm_http_client() -> Result<&'static reqwest::blocking::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::blocking::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            #[allow(unused_mut)]
            let mut builder = reqwest::blocking::Client::builder()
                .connect_timeout(Duration::from_secs(10))
                .tcp_keepalive(Some(Duration::from_secs(15)))
                .pool_max_idle_per_host(4)
                .redirect(reqwest::redirect::Policy::none());
            #[cfg(feature = "web")]
            {
                builder = builder.dns_resolver(std::sync::Arc::new(SafeWebDnsResolver));
                if !allow_local_llm_in_web() {
                    builder = builder.no_proxy();
                }
            }
            builder
                .build()
                .map_err(|e| format!("创建模型 HTTP 客户端失败: {e}"))
        })
        .as_ref()
        .map_err(Clone::clone)
}

/// Web 模式下在发包前校验证书目标域名的 DNS 解析结果，拦截解析到私网/本机/云元数据 IP 的域名。
fn validate_resolved_host(base: &str) -> Result<(), String> {
    if !cfg!(feature = "web") || allow_local_llm_in_web() {
        return Ok(());
    }
    let parsed = reqwest::Url::parse(base)
        .map_err(|_| "DeepSeek Base URL 格式无效".to_string())?;
    let Some(raw_host) = parsed.host_str().filter(|h| !h.is_empty()) else {
        return Err("DeepSeek Base URL 缺少主机名".into());
    };
    let host = raw_host.trim_matches(['[', ']']);
    let port = parsed.port_or_known_default().unwrap_or(443);
    if let Ok(ip) = host.parse::<std::net::IpAddr>() {
        if is_private_or_local_ip(ip) {
            return Err("Web 模式下禁止将 API 地址指向本机或内网地址".into());
        }
        return Ok(());
    }
    let addrs = (host, port)
        .to_socket_addrs()
        .map_err(|e| format!("无法解析模型接口域名: {e}"))?;
    let mut saw_any = false;
    for addr in addrs {
        saw_any = true;
        if is_private_or_local_ip(addr.ip()) {
            return Err("Web 模式下目标域名解析到了本机或内网地址，已拦截".into());
        }
    }
    if !saw_any {
        return Err("模型接口域名未解析到有效 IP 地址".into());
    }
    Ok(())
}

fn is_aborted(cancel: Option<&AtomicBool>, abort: Option<&AtomicBool>) -> bool {
    cancel.is_some_and(|c| c.load(Ordering::SeqCst))
        || abort.is_some_and(|a| a.load(Ordering::Acquire))
}

fn sleep_cancelable_any(
    total: Duration,
    cancel: Option<&AtomicBool>,
    abort: Option<&AtomicBool>,
) -> bool {
    let start = std::time::Instant::now();
    while start.elapsed() < total {
        if is_aborted(cancel, abort) {
            return true;
        }
        let remain = total.saturating_sub(start.elapsed());
        std::thread::sleep(remain.min(Duration::from_millis(80)));
    }
    is_aborted(cancel, abort)
}

pub(crate) fn chat_completion_json(
    base: &str,
    api_key: &str,
    model: &str,
    system_content: &str,
    user_content: &str,
    timeout: Duration,
    cancel: Option<&AtomicBool>,
) -> Result<String, String> {
    chat_completion_inner(
        base,
        api_key,
        model,
        system_content,
        user_content,
        timeout,
        true,
        cancel,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn chat_completion_json_with_abort(
    base: &str,
    api_key: &str,
    model: &str,
    system_content: &str,
    user_content: &str,
    timeout: Duration,
    cancel: Option<&AtomicBool>,
    abort: Option<&AtomicBool>,
) -> Result<String, String> {
    chat_completion_inner(
        base,
        api_key,
        model,
        system_content,
        user_content,
        timeout,
        true,
        cancel,
        abort,
    )
}

#[allow(clippy::too_many_arguments)]
fn chat_completion_stream(
    base: &str,
    api_key: &str,
    model: &str,
    system_content: &str,
    user_content: &str,
    timeout: Duration,
    cancel: &AtomicBool,
    on_delta: &mut impl FnMut(&str),
) -> Result<String, String> {
    validate_base_url(base)?;
    validate_resolved_host(base)?;
    let url = format!("{base}/chat/completions");
    let client = llm_http_client()?;
    let deadline = std::time::Instant::now() + timeout;
    let mut attempt = 0u8;
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err("已取消分析".into());
        }
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        if remaining < Duration::from_secs(5) {
            return Err("模型接口响应超时，请稍后重试".into());
        }
        attempt += 1;
        let body = build_chat_body(model, system_content, user_content, false, true);
        let mut req = client
            .post(&url)
            .timeout(remaining)
            .header("content-type", "application/json")
            .header("accept", "text/event-stream, application/json")
            .json(&body);
        if !api_key.trim().is_empty() {
            req = req.bearer_auth(api_key);
        }
        let send = req.send();
        let response = match send {
            Ok(resp) => resp,
            // 仅对建连失败重试，禁止对整包读超时重试（避免 2×180s 卡顿及重复 Token 计费）。
            Err(err) if attempt < 2 && err.is_connect() => {
                if sleep_cancelable_any(Duration::from_millis(1200), Some(cancel), None) {
                    return Err("已取消分析".into());
                }
                continue;
            }
            Err(err) => return Err(format!("请求模型接口失败: {}", err.without_url())),
        };
        let status = response.status();
        if status.is_redirection() {
            return Err(format!("模型接口返回了重定向（HTTP {}），已拒绝跟随", status.as_u16()));
        }
        let retryable = matches!(status.as_u16(), 429 | 500 | 502 | 503 | 504);
        if retryable && attempt < 2 {
            let delay = retry_delay_from_headers(&response);
            drop(response);
            if std::time::Instant::now() + delay + Duration::from_secs(5) >= deadline {
                return Err("模型接口响应超时，请稍后重试".into());
            }
            if sleep_cancelable_any(delay, Some(cancel), None) {
                return Err("已取消分析".into());
            }
            continue;
        }
        if !status.is_success() {
            let bytes = http::read_bounded(response)?;
            let text = String::from_utf8_lossy(&bytes);
            return Err(format_api_error(status.as_u16(), &text));
        }

        // 若第三方兼容接口忽略 stream=true 并直接返回 application/json，则平滑降级解析整包。
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();
        if content_type.contains("application/json") {
            let bytes = http::read_bounded(response)?;
            let payload: Value =
                serde_json::from_slice(&bytes).map_err(|e| format!("模型接口返回不是 JSON: {e}"))?;
            let content =
                extract_message_content(&payload).ok_or_else(|| "模型未返回文本内容".to_string())?;
            on_delta(&content);
            return Ok(content);
        }

        let mut reader = BufReader::new(response.take(MAX_SSE_STREAM_BYTES + 1));
        let mut raw_line = Vec::<u8>::with_capacity(512);
        let mut total_read = 0u64;
        let mut full = String::with_capacity(2048);
        let mut saw_sse_line = false;
        let mut raw_fallback = String::new();
        loop {
            if cancel.load(Ordering::SeqCst) {
                return Err("已取消分析".into());
            }
            raw_line.clear();
            let n = reader
                .read_until(b'\n', &mut raw_line)
                .map_err(|e| format!("读取流式响应失败: {e}"))?;
            if n == 0 {
                break;
            }
            total_read = total_read.saturating_add(n as u64);
            if total_read > MAX_SSE_STREAM_BYTES || raw_line.len() > MAX_SSE_LINE_BYTES {
                return Err("模型流式响应超过安全体积上限，已中止".into());
            }
            let line = String::from_utf8_lossy(&raw_line);
            let trimmed = line.trim();
            if trimmed.starts_with("data:") || trimmed.starts_with("event:") || trimmed.starts_with(':') {
                saw_sse_line = true;
            } else if !saw_sse_line && raw_fallback.len() < 256 * 1024 {
                raw_fallback.push_str(&line);
            }
            match parse_sse_line(&line) {
                SseLine::Delta(delta) => {
                    full.push_str(&delta);
                    on_delta(&delta);
                }
                SseLine::Ignore => {}
                SseLine::Done => break,
                SseLine::Error(msg) => return Err(format!("模型流式输出错误: {msg}")),
            }
        }
        if cancel.load(Ordering::SeqCst) {
            return Err("已取消分析".into());
        }
        if !full.trim().is_empty() {
            return Ok(full);
        }
        if !raw_fallback.trim().is_empty() {
            if let Ok(payload) = serde_json::from_str::<Value>(&raw_fallback) {
                if let Some(content) = extract_message_content(&payload) {
                    on_delta(&content);
                    return Ok(content);
                }
            }
        }
        return Err("模型未返回文本内容".into());
    }
}

#[allow(clippy::too_many_arguments)]
fn chat_completion_inner(
    base: &str,
    api_key: &str,
    model: &str,
    system_content: &str,
    user_content: &str,
    timeout: Duration,
    mut json_mode: bool,
    cancel: Option<&AtomicBool>,
    abort: Option<&AtomicBool>,
) -> Result<String, String> {
    if cancel.is_some_and(|c| c.load(Ordering::SeqCst)) {
        return Err("已取消分析".into());
    }
    if abort.is_some_and(|a| a.load(Ordering::Acquire)) {
        return Err("已中止兄弟分组".into());
    }
    validate_base_url(base)?;
    validate_resolved_host(base)?;
    let url = format!("{base}/chat/completions");
    let client = llm_http_client()?;
    let deadline = std::time::Instant::now() + timeout;
    let mut attempt = 0u8;
    loop {
        if cancel.is_some_and(|c| c.load(Ordering::SeqCst)) {
            return Err("已取消分析".into());
        }
        if abort.is_some_and(|a| a.load(Ordering::Acquire)) {
            return Err("已中止兄弟分组".into());
        }
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        if remaining < Duration::from_secs(5) {
            return Err("模型接口响应超时，请稍后重试".into());
        }
        attempt += 1;
        let body = build_chat_body(model, system_content, user_content, json_mode, false);
        let mut req = client
            .post(&url)
            .timeout(remaining)
            .header("content-type", "application/json")
            .json(&body);
        if !api_key.trim().is_empty() {
            req = req.bearer_auth(api_key);
        }
        let send = req.send();
        let response = match send {
            Ok(resp) => resp,
            // 仅对建连失败重试，禁止对长超时重试以免倍增等待与重复扣费。
            Err(err) if attempt < 2 && err.is_connect() => {
                if sleep_cancelable_any(Duration::from_millis(1200), cancel, abort) {
                    return Err(if cancel.is_some_and(|c| c.load(Ordering::SeqCst)) {
                        "已取消分析".into()
                    } else {
                        "已中止兄弟分组".into()
                    });
                }
                continue;
            }
            Err(err) => return Err(format!("请求模型接口失败: {}", err.without_url())),
        };
        if cancel.is_some_and(|c| c.load(Ordering::SeqCst)) {
            return Err("已取消分析".into());
        }
        if abort.is_some_and(|a| a.load(Ordering::Acquire)) {
            return Err("已中止兄弟分组".into());
        }
        let status = response.status();
        if status.is_redirection() {
            return Err(format!("模型接口返回了重定向（HTTP {}），已拒绝跟随", status.as_u16()));
        }
        let retryable = matches!(status.as_u16(), 429 | 500 | 502 | 503 | 504);
        if retryable && attempt < 2 {
            let delay = retry_delay_from_headers(&response);
            drop(response);
            if std::time::Instant::now() + delay + Duration::from_secs(5) >= deadline {
                return Err("模型接口响应超时，请稍后重试".into());
            }
            if sleep_cancelable_any(delay, cancel, abort) {
                return Err(if cancel.is_some_and(|c| c.load(Ordering::SeqCst)) {
                    "已取消分析".into()
                } else {
                    "已中止兄弟分组".into()
                });
            }
            continue;
        }
        let bytes = http::read_bounded(response)?;
        if !status.is_success() {
            let text = String::from_utf8_lossy(&bytes);
            // 兼容部分第三方 OpenAI 代理不支持 response_format: json_object 的情况
            if status.as_u16() == 400 && json_mode && attempt < 2 && text.to_ascii_lowercase().contains("response_format") {
                json_mode = false;
                continue;
            }
            return Err(format_api_error(status.as_u16(), &text));
        }
        let payload: Value =
            serde_json::from_slice(&bytes).map_err(|e| format!("模型接口返回不是 JSON: {e}"))?;
        return extract_message_content(&payload).ok_or_else(|| "模型未返回文本内容".into());
    }
}

fn format_api_error(status: u16, text: &str) -> String {
    if let Ok(value) = serde_json::from_str::<Value>(text) {
        if let Some(msg) = value
            .pointer("/error/message")
            .and_then(Value::as_str)
            .or_else(|| value.get("message").and_then(Value::as_str))
        {
            return format!("DeepSeek HTTP {status}: {msg}");
        }
    }
    let snippet = text.trim().chars().take(180).collect::<String>();
    if snippet.is_empty() {
        format!("DeepSeek HTTP {status}")
    } else {
        format!("DeepSeek HTTP {status}: {snippet}")
    }
}

fn extract_text_value(value: &Value) -> Option<String> {
    match value {
        Value::String(s) => (!s.trim().is_empty()).then(|| s.clone()),
        Value::Array(parts) => {
            let mut out = String::new();
            for part in parts {
                if let Some(t) = part.get("text").and_then(Value::as_str) {
                    out.push_str(t);
                } else if let Some(t) = part.get("content").and_then(Value::as_str) {
                    out.push_str(t);
                }
            }
            (!out.trim().is_empty()).then_some(out)
        }
        _ => None,
    }
}

fn extract_message_content(payload: &Value) -> Option<String> {
    // 依次检查 content / delta.content / reasoning_content，确保 content 为 "" 或 null 时正确回退到 reasoning_content。
    for ptr in [
        "/choices/0/message/content",
        "/choices/0/delta/content",
        "/choices/0/message/reasoning_content",
    ] {
        if let Some(text) = payload.pointer(ptr).and_then(extract_text_value) {
            return Some(text);
        }
    }
    None
}

pub fn test_connection(api_key: &str, base_url: &str, model: &str) -> Result<String, String> {
    let base = if base_url.trim().is_empty() {
        DEFAULT_BASE_URL
    } else {
        base_url.trim().trim_end_matches('/')
    };
    validate_base_url(base)?;
    validate_resolved_host(base)?;
    let key = api_key.trim();
    if key.is_empty() && !is_loopback_base_url(base) {
        return Err("API Key 不能为空，请先填写 Key".into());
    }
    let m = if model.trim().is_empty() {
        DEFAULT_MODEL
    } else {
        model.trim()
    };
    let start = std::time::Instant::now();
    let url = format!("{base}/chat/completions");
    let client = llm_http_client()?;
    let max_tokens = if is_reasoning_model(m) { 64 } else { 8 };
    let body = json!({
        "model": m,
        "messages": [
            {"role": "user", "content": "ping"}
        ],
        "max_tokens": max_tokens
    });
    let mut req = client
        .post(&url)
        .timeout(Duration::from_secs(20))
        .header("content-type", "application/json")
        .json(&body);
    if !key.is_empty() {
        req = req.bearer_auth(key);
    }
    let response = req
        .send()
        .map_err(|e| format!("连接模型接口失败: {}", e.without_url()))?;
    let status = response.status();
    if status.is_redirection() {
        return Err(format!("模型接口返回了重定向（HTTP {}），已拒绝跟随", status.as_u16()));
    }
    let bytes = http::read_bounded(response)?;
    let text = String::from_utf8_lossy(&bytes);
    if !status.is_success() {
        return Err(format_api_error(status.as_u16(), &text));
    }
    let payload: Value = serde_json::from_str(&text)
        .map_err(|_| "接口返回了非 JSON 内容，请检查 Base URL 是否指向兼容 Chat Completions 接口".to_string())?;
    if payload.get("choices").is_none() {
        return Err("接口返回缺少 choices 字段，请检查 Base URL 配置".into());
    }
    let elapsed = start.elapsed().as_millis();
    Ok(format!("连通测试成功！模型 {m} 响应正常，延迟约 {elapsed}ms"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fills_blank_stock_slot() {
        let out = fill_stock_prompt(DEFAULT_ANALYSIS_PROMPT, "平安银行", "000001");
        assert!(out.contains("【股票名称/代码：平安银行 / 000001】"));
        assert!(!out.contains("______"));
    }

    #[test]
    fn fills_named_placeholders() {
        let out = fill_stock_prompt("分析 {name}（{code}）", "贵州茅台", "600519");
        assert_eq!(out, "分析 贵州茅台（600519）");
    }

    #[test]
    fn score_prompt_injects_analysis() {
        let out = fill_score_prompt(DEFAULT_SCORE_PROMPT, "平安银行", "000001", "清单正文");
        assert!(out.contains("清单正文"));
        assert!(out.contains("平安银行 / 000001"));
    }

    #[test]
    fn parse_score_json() {
        let card = parse_score_payload(r#"{"score": 72, "label": "谨慎关注", "reason": "现金流偏弱"}"#);
        assert_eq!(card.score, Some(72));
        assert_eq!(card.label.as_deref(), Some("谨慎关注"));
        assert_eq!(card.reason.as_deref(), Some("现金流偏弱"));
    }

    #[test]
    fn parse_score_from_fenced_json() {
        let card = parse_score_payload("```json\n{\"score\": 88, \"label\": \"相对稳健\"}\n```");
        assert_eq!(card.score, Some(88));
        assert_eq!(card.label.as_deref(), Some("相对稳健"));
    }

    #[test]
    fn parse_score_plain_text() {
        let card = parse_score_payload("综合评分：65 分，建议谨慎。");
        assert_eq!(card.score, Some(65));
    }

    #[test]
    fn fill_stock_prompt_appends_code_when_name_is_empty() {
        let out = fill_stock_prompt("请分析当前标的", "", "000001");
        assert_eq!(out, "股票名称/代码：000001\n\n请分析当前标的");
    }

    #[test]
    fn extract_json_object_handles_surrounding_braces_and_fences() {
        let raw = "说明：{前置注释}\n```json\n{\"score\": 82, \"label\": \"观察\", \"reason\": \"量价配合\"}\n```\n备注：{风险提示}";
        let card = parse_score_payload(raw);
        assert_eq!(card.score, Some(82));
        assert_eq!(card.label.as_deref(), Some("观察"));
        assert_eq!(card.reason.as_deref(), Some("量价配合"));

        let neg = parse_score_payload(r#"{"score": -10, "label": "回避"}"#);
        assert_eq!(neg.score, None);
    }

    #[test]
    fn validate_base_url_rejects_non_http() {
        assert!(validate_base_url("https://api.deepseek.com").is_ok());
        #[cfg(feature = "web")]
        {
            assert!(validate_base_url("http://127.0.0.1:8080/v1").is_err());
            assert!(validate_base_url("http://169.254.169.254/latest").is_err());
            assert!(validate_base_url("https://192.168.1.10/v1").is_err());
        }
        #[cfg(not(feature = "web"))]
        {
            assert!(validate_base_url("http://127.0.0.1:8080/v1").is_ok());
            assert!(validate_base_url("http://api.deepseek.com").is_err());
        }
        assert!(validate_base_url("ftp://example.com").is_err());
        assert!(validate_base_url("api.deepseek.com").is_err());
        assert!(validate_base_url("https://api.deepseek.com\nfoo").is_err());
        assert!(validate_base_url("https://api.deepseek.com?key=1").is_err());
        assert!(validate_base_url("https://api.deepseek.com#frag").is_err());
        assert!(validate_base_url("https:///v1").is_err());
        assert!(is_reasoning_model("deepseek-reasoner"));
        assert!(is_reasoning_model("o3-mini"));
        assert!(!is_reasoning_model("deepseek-chat"));
        assert!(is_loopback_base_url("http://127.0.0.1:11434/v1"));
        assert!(is_loopback_base_url("http://localhost:11434/v1"));
        assert!(!is_loopback_base_url("https://api.deepseek.com"));
    }

    #[test]
    fn parse_score_handles_single_line_fence_and_skips_unrelated_json() {
        let single_line = "```json {\"score\": 91, \"label\": \"强势\", \"reason\": \"量价齐升\"} ```";
        let card = parse_score_payload(single_line);
        assert_eq!(card.score, Some(91));
        assert_eq!(card.label.as_deref(), Some("强势"));

        let multi = r#"前置 {"meta": "info"} 结论 {"score": 77, "label": "观察", "reason": "趋势良好"}"#;
        let card2 = parse_score_payload(multi);
        assert_eq!(card2.score, Some(77));
        assert_eq!(card2.label.as_deref(), Some("观察"));
    }

    #[test]
    fn extract_inline_score_strips_comment_and_parses_card() {
        let raw = "## 短线结论\n量价齐升，可关注。\n\n<!--GP_SCORE:{\"score\": 84, \"label\": \"可关注\", \"reason\": \"放量突破且承接稳健\"}-->";
        let (body, card) = extract_inline_score(raw);
        assert_eq!(body, "## 短线结论\n量价齐升，可关注。");
        let card = card.expect("expected inline score card");
        assert_eq!(card.score, Some(84));
        assert_eq!(card.label.as_deref(), Some("可关注"));
        assert_eq!(card.reason.as_deref(), Some("放量突破且承接稳健"));

        let no_marker = "## 短线结论\n普通分析正文";
        let (body2, card2) = extract_inline_score(no_marker);
        assert_eq!(body2, no_marker);
        assert!(card2.is_none());
    }

    #[test]
    fn parse_sse_line_handles_delta_comments_and_done() {
        assert_eq!(parse_sse_line("\n"), SseLine::Ignore);
        assert_eq!(parse_sse_line(": keep-alive\n"), SseLine::Ignore);
        assert_eq!(
            parse_sse_line("data: {\"choices\":[{\"delta\":{\"content\":\"你好\"}}]}\n"),
            SseLine::Delta("你好".into())
        );
        assert_eq!(
            parse_sse_line(
                "data: {\"choices\":[{\"delta\":{\"content\":[{\"type\":\"text\",\"text\":\"数组分片\"}]}}]}\n"
            ),
            SseLine::Delta("数组分片".into())
        );
        assert_eq!(
            parse_sse_line("data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"思考中\"}}]}\n"),
            SseLine::Ignore
        );
        assert_eq!(
            parse_sse_line("data: {\"error\":{\"message\":\"rate limit exceeded\"}}\n"),
            SseLine::Error("rate limit exceeded".into())
        );
        assert_eq!(parse_sse_line("data: [DONE]\n"), SseLine::Done);
    }

    #[test]
    fn private_ip_blocklist_covers_special_ipv4_and_ipv6_tunnels() {
        let blocked = [
            "0.1.2.3",
            "127.0.0.1",
            "100.64.0.1",
            "169.254.169.254",
            "192.0.2.1",
            "198.18.0.1",
            "240.0.0.1",
            "::1",
            "::ffff:127.0.0.1",
            "::127.0.0.1",
            "64:ff9b::127.0.0.1",
            "64:ff9b:1::1",
            "2002:7f00:0001::1",
            "2001::1",
            "fec0::1",
            "100::1",
        ];
        for raw in blocked {
            let ip: std::net::IpAddr = raw.parse().unwrap();
            assert!(is_private_or_local_ip(ip), "expected blocked: {raw}");
        }
        for raw in ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"] {
            let ip: std::net::IpAddr = raw.parse().unwrap();
            assert!(!is_private_or_local_ip(ip), "expected public: {raw}");
        }
    }

    #[test]
    fn streaming_score_tag_filter_strips_split_marker_and_flushes_non_marker() {
        let mut emitted = String::new();
        let mut filter = StreamingScoreTagFilter::new();
        let chunks = [
            "短线结论：量价配合良好。\n<!",
            "--GP_",
            "SCORE:{\"score\":88,\"label\":\"可关注\"}-->",
            "尾随内容不应露出",
        ];
        for chunk in chunks {
            filter.push(chunk, &mut |s| emitted.push_str(s));
        }
        filter.finish(&mut |s| emitted.push_str(s));
        assert_eq!(emitted, "短线结论：量价配合良好。\n");

        // 非评分标记的普通注释前缀在结束时必须完整冲刷，不可丢失文本
        let mut plain = String::new();
        let mut filter2 = StreamingScoreTagFilter::new();
        for chunk in ["说明<!", "-- 普通备注 -->"] {
            filter2.push(chunk, &mut |s| plain.push_str(s));
        }
        filter2.finish(&mut |s| plain.push_str(s));
        assert_eq!(plain, "说明<!-- 普通备注 -->");
    }

    #[test]
    fn extract_message_content_falls_back_to_reasoning_when_content_empty_or_null() {
        let empty_str = json!({
            "choices": [{ "message": { "content": "  ", "reasoning_content": "推理正文" } }]
        });
        assert_eq!(
            extract_message_content(&empty_str).as_deref(),
            Some("推理正文")
        );

        let null_val = json!({
            "choices": [{ "message": { "content": null, "reasoning_content": "空值回退" } }]
        });
        assert_eq!(
            extract_message_content(&null_val).as_deref(),
            Some("空值回退")
        );

        let normal = json!({
            "choices": [{ "message": { "content": "正式回答", "reasoning_content": "思考" } }]
        });
        assert_eq!(extract_message_content(&normal).as_deref(), Some("正式回答"));
    }
}
