use std::collections::{HashMap, HashSet, VecDeque};
use std::env;
use std::io::{self, BufRead, Write};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{bail, Context, Result};
use audiopus::coder::{Decoder, Encoder};
use audiopus::{Application, Bitrate, Channels, SampleRate, Signal};
use base64::Engine;
use clap::Parser;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{SampleFormat, Stream};
use futures::prelude::*;
use serde::{Deserialize, Serialize};
use slog::o;
use tokio::sync::mpsc;
use tsclientlib::audio::AudioHandler;
use tsclientlib::messages::c2s;
use tsclientlib::{
    ChannelId, Connection, DisconnectOptions, MessageHandle, OutCommandExt, StreamItem,
};
use tsproto_packets::packets::{AudioData, CodecType, InAudioBuf, OutAudio};
use tsproto_types::crypto::encode_password;

#[derive(Parser, Debug)]
struct Args {
    #[arg(long)]
    session: Option<String>,
    #[arg(long)]
    host: Option<String>,
    #[arg(long)]
    port: Option<u16>,
    #[arg(long)]
    nickname: Option<String>,
    #[arg(long)]
    channel: Option<u64>,
    #[arg(long = "channel-name")]
    channel_name: Option<String>,
    #[arg(long = "server-password")]
    server_password: Option<String>,
    #[arg(long = "channel-password")]
    channel_password: Option<String>,
    #[arg(long)]
    loopback: bool,
}

#[derive(Debug, Clone)]
struct BridgeConfig {
    session_id: String,
    host: String,
    port: u16,
    nickname: String,
    channel_id: u64,
    channel_name: String,
    server_password: String,
    channel_password: String,
    channel_codec: Option<CodecType>,
    loopback: bool,
    send_audio_mode: SendAudioMode,
    bot_audio: BotAudioConfig,
}

#[derive(Debug, Clone, Copy, Eq, PartialEq)]
enum SendAudioMode {
    Disabled,
    Silence,
    Transcode,
    Raw,
    BotTranscode,
}

#[derive(Debug, Clone, Copy)]
struct BotAudioConfig {
    codec: CodecType,
    idle_end: Option<Duration>,
    startup_mute: Duration,
    vad_threshold: f32,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type")]
enum InMessage {
    #[serde(rename = "browserRtp")]
    BrowserRtp {
        #[serde(rename = "sequenceNumber")]
        sequence_number: Option<u16>,
        timestamp: Option<u32>,
        marker: Option<bool>,
        #[serde(rename = "payloadType")]
        payload_type: Option<u8>,
        payload: String,
    },
    #[serde(rename = "channelMove")]
    ChannelMove {
        #[serde(rename = "channelId")]
        channel_id: u64,
        #[serde(rename = "channelPassword")]
        channel_password: String,
    },
    #[serde(rename = "clientMute")]
    ClientMute {
        #[serde(rename = "inputMuted")]
        input_muted: Option<bool>,
        #[serde(rename = "outputMuted")]
        output_muted: Option<bool>,
    },
    #[serde(rename = "clientVolume")]
    ClientVolume {
        #[serde(rename = "clientId")]
        client_id: u16,
        #[serde(rename = "volumeDb")]
        volume_db: f32,
    },
    #[serde(rename = "stop")]
    Stop,
}

#[derive(Debug, Serialize)]
struct OutMessage<'a> {
    #[serde(rename = "type")]
    message_type: &'a str,
    state: Option<&'a str>,
    message: Option<String>,
    payload: Option<&'a str>,
    #[serde(rename = "sequenceNumber")]
    sequence_number: Option<u16>,
    timestamp: Option<u32>,
    marker: Option<bool>,
    #[serde(rename = "payloadType")]
    payload_type: Option<u8>,
    #[serde(rename = "rtpPackets")]
    rtp_packets: Option<u64>,
    #[serde(rename = "rtpBytes")]
    rtp_bytes: Option<u64>,
    #[serde(rename = "uptimeMs")]
    uptime_ms: Option<u128>,
}

#[derive(Debug, Default)]
struct Stats {
    started_at: Option<Instant>,
    browser_rtp_packets: u64,
    browser_rtp_bytes: u64,
    ts3_audio_packets: u64,
    ts3_audio_bytes: u64,
}

#[tokio::main]
async fn main() -> Result<()> {
    let args = Args::parse();
    let config = BridgeConfig::from_args(args);

    if config.loopback {
        let mut client = DiagnosticLoopbackClient::new(config);
        return client.run();
    }

    run_real_ts3_bridge(config).await
}

impl BridgeConfig {
    fn from_args(args: Args) -> Self {
        let loopback =
            args.loopback || env::var("BRIDGE_DIAGNOSTIC_LOOPBACK").ok().as_deref() == Some("1");
        Self {
            session_id: args
                .session
                .or_else(|| env::var("BRIDGE_SESSION_ID").ok())
                .unwrap_or_else(|| "unknown".to_string()),
            host: args
                .host
                .or_else(|| env::var("BRIDGE_TS3_HOST").ok())
                .unwrap_or_else(|| "127.0.0.1".to_string()),
            port: args
                .port
                .or_else(|| {
                    env::var("BRIDGE_TS3_SERVER_PORT")
                        .ok()
                        .and_then(|v| v.parse().ok())
                })
                .unwrap_or(9987),
            nickname: args
                .nickname
                .or_else(|| env::var("BRIDGE_NICKNAME").ok())
                .unwrap_or_else(|| "WebBridge".to_string()),
            channel_id: args
                .channel
                .or_else(|| {
                    env::var("BRIDGE_CHANNEL_ID")
                        .ok()
                        .and_then(|v| v.parse().ok())
                })
                .unwrap_or(0),
            channel_name: args
                .channel_name
                .or_else(|| env::var("BRIDGE_CHANNEL_NAME").ok())
                .unwrap_or_default(),
            server_password: args
                .server_password
                .or_else(|| env::var("BRIDGE_TS3_SERVER_PASSWORD").ok())
                .unwrap_or_default(),
            channel_password: args
                .channel_password
                .or_else(|| env::var("BRIDGE_TS3_CHANNEL_PASSWORD").ok())
                .unwrap_or_default(),
            channel_codec: env::var("BRIDGE_CHANNEL_CODEC")
                .ok()
                .and_then(|value| parse_channel_codec(&value)),
            loopback,
            send_audio_mode: SendAudioMode::from_env(),
            bot_audio: BotAudioConfig::from_env(),
        }
    }
}

impl SendAudioMode {
    fn from_env() -> Self {
        match env::var("BRIDGE_TS3_SEND_AUDIO") {
            Ok(value) => match value.trim().to_ascii_lowercase().as_str() {
                "experimental-silence" if unsafe_ts3_c2s_enabled() => Self::Silence,
                "experimental-transcode" if unsafe_ts3_c2s_enabled() => Self::Transcode,
                "experimental-raw" if unsafe_ts3_c2s_enabled() => Self::Raw,
                "bot-transcode" | "musicbot-transcode" if ts3_bot_mode_enabled() => {
                    Self::BotTranscode
                }
                _ => Self::Disabled,
            },
            Err(_) => Self::Disabled,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Disabled => "disabled for safety",
            Self::Silence => "enabled with experimental Opus silence",
            Self::Transcode => "enabled with experimental Opus transcode",
            Self::Raw => "enabled with experimental raw passthrough",
            Self::BotTranscode => "enabled with music-bot-style Opus transcode",
        }
    }
}

impl BotAudioConfig {
    fn from_env() -> Self {
        Self {
            codec: bot_codec_from_env(),
            idle_end: bot_idle_end_from_env(),
            startup_mute: Duration::from_millis(env_u64_clamped(
                "BRIDGE_TS3_BOT_STARTUP_MUTE_MS",
                1500,
                0,
                10000,
            )),
            vad_threshold: env_f32("BRIDGE_TS3_BOT_VAD_THRESHOLD", 0.003).clamp(0.0, 1.0),
        }
    }
}

fn bot_idle_end_from_env() -> Option<Duration> {
    let value = env::var("BRIDGE_TS3_BOT_IDLE_END_MS")
        .ok()
        .and_then(|raw| raw.trim().parse::<u64>().ok());
    match value {
        Some(0) => None,
        Some(milliseconds) => Some(Duration::from_millis(milliseconds.clamp(700, 5000))),
        None => None,
    }
}

fn unsafe_ts3_c2s_enabled() -> bool {
    env::var("BRIDGE_ENABLE_UNSAFE_TS3_C2S").ok().as_deref()
        == Some("I_UNDERSTAND_TS3_CLIENTS_MAY_CRASH")
}

fn ts3_bot_mode_enabled() -> bool {
    env::var("BRIDGE_ENABLE_TS3_BOT_MODE").ok().as_deref() == Some("1")
}

fn unsafe_ts3_c2s_requested() -> bool {
    matches!(
        env::var("BRIDGE_TS3_SEND_AUDIO")
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase()
            .as_str(),
        "experimental-silence" | "experimental-transcode" | "experimental-raw"
    )
}

fn ts3_bot_mode_requested() -> bool {
    matches!(
        env::var("BRIDGE_TS3_SEND_AUDIO")
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase()
            .as_str(),
        "bot-transcode" | "musicbot-transcode"
    )
}

fn bot_codec_from_env() -> CodecType {
    match env::var("BRIDGE_TS3_BOT_CODEC")
        .unwrap_or_else(|_| "voice".to_string())
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "music" | "opusmusic" | "opus-music" => CodecType::OpusMusic,
        _ => CodecType::OpusVoice,
    }
}

fn env_u64(name: &str, default: u64) -> u64 {
    env::var(name)
        .ok()
        .and_then(|value| value.trim().parse::<u64>().ok())
        .unwrap_or(default)
}

fn env_u64_clamped(name: &str, default: u64, min: u64, max: u64) -> u64 {
    env_u64(name, default).clamp(min, max)
}

fn env_f32(name: &str, default: f32) -> f32 {
    env::var(name)
        .ok()
        .and_then(|value| value.trim().parse::<f32>().ok())
        .unwrap_or(default)
}

fn parse_channel_codec(value: &str) -> Option<CodecType> {
    match value.trim() {
        "0" | "SpeexNarrowband" | "speex-narrowband" => Some(CodecType::SpeexNarrowband),
        "1" | "SpeexWideband" | "speex-wideband" => Some(CodecType::SpeexWideband),
        "2" | "SpeexUltrawideband" | "speex-ultrawideband" => Some(CodecType::SpeexUltrawideband),
        "3" | "CeltMono" | "celt-mono" => Some(CodecType::CeltMono),
        "4" | "OpusVoice" | "opus-voice" => Some(CodecType::OpusVoice),
        "5" | "OpusMusic" | "opus-music" => Some(CodecType::OpusMusic),
        _ => None,
    }
}

struct DiagnosticLoopbackClient {
    config: BridgeConfig,
    stats: Stats,
}

impl DiagnosticLoopbackClient {
    fn new(config: BridgeConfig) -> Self {
        Self {
            config,
            stats: Stats {
                started_at: Some(Instant::now()),
                ..Stats::default()
            },
        }
    }

    fn run(&mut self) -> Result<()> {
        emit_status(
            "native-loopback-started",
            format!(
                "Native loopback bridge started: session={} nickname={}",
                self.config.session_id, self.config.nickname
            ),
        )?;

        for line in io::stdin().lock().lines() {
            let line = line.context("Failed to read stdin")?;
            if line.trim().is_empty() {
                continue;
            }

            let message: InMessage =
                serde_json::from_str(&line).context("Invalid bridge stdin JSON")?;
            match message {
                InMessage::Stop => break,
                InMessage::ChannelMove { .. } => {
                    emit_status(
                        "native-loopback-ignored-move",
                        "Diagnostic loopback does not support channel switching.".to_string(),
                    )?;
                }
                InMessage::ClientMute { .. } => {
                    emit_status(
                        "native-loopback-ignored-mute",
                        "Diagnostic loopback does not support TS3 mute synchronization."
                            .to_string(),
                    )?;
                }
                InMessage::ClientVolume { .. } => {
                    emit_status(
                        "native-loopback-ignored-volume",
                        "Diagnostic loopback does not support per-user volume.".to_string(),
                    )?;
                }
                InMessage::BrowserRtp {
                    sequence_number,
                    timestamp,
                    marker,
                    payload_type,
                    payload,
                } => {
                    self.handle_browser_rtp(
                        sequence_number,
                        timestamp,
                        marker,
                        payload_type,
                        &payload,
                    )?;
                }
            }
        }

        emit_status(
            "native-bridge-stopped",
            "Native bridge process stopped.".to_string(),
        )?;
        Ok(())
    }

    fn handle_browser_rtp(
        &mut self,
        sequence_number: Option<u16>,
        timestamp: Option<u32>,
        marker: Option<bool>,
        payload_type: Option<u8>,
        payload: &str,
    ) -> Result<()> {
        let payload_bytes = base64::engine::general_purpose::STANDARD
            .decode(payload)
            .context("Invalid base64 RTP payload")?
            .len() as u64;

        self.stats.browser_rtp_packets += 1;
        self.stats.browser_rtp_bytes += payload_bytes;

        if self.stats.browser_rtp_packets == 1 {
            emit_status(
                "native-receiving-browser-rtp",
                "Native bridge received browser RTP.".to_string(),
            )?;
        }

        emit(&OutMessage {
            message_type: "ts3Opus",
            state: Some("native-loopback"),
            message: None,
            payload: Some(payload),
            sequence_number,
            timestamp,
            marker,
            payload_type,
            rtp_packets: None,
            rtp_bytes: None,
            uptime_ms: None,
        })?;

        if self.stats.browser_rtp_packets % 250 == 0 {
            emit_stats(&self.stats)?;
        }

        Ok(())
    }
}

async fn run_real_ts3_bridge(config: BridgeConfig) -> Result<()> {
    let mut stats = Stats {
        started_at: Some(Instant::now()),
        ..Stats::default()
    };

    emit_status(
        "native-bridge-started",
        format!(
            "Starting native TS3 bridge: session={} nickname={} address={}:{} channel_id={} channel_name={}",
            config.session_id,
            config.nickname,
            config.host,
            config.port,
            config.channel_id,
            if config.channel_name.is_empty() { "-" } else { &config.channel_name }
        ),
    )?;

    let address = format!("{}:{}", config.host, config.port);
    let mut options = Connection::build(address)
        .name(config.nickname.clone())
        .input_hardware_enabled(true)
        .output_hardware_enabled(true);

    if config.channel_id > 0 {
        options = options.channel_id(ChannelId(config.channel_id));
    } else if !config.channel_name.trim().is_empty() {
        options = options.channel(config.channel_name.clone());
    }

    if !config.server_password.is_empty() {
        options = options.password(config.server_password.clone());
    }

    if !config.channel_password.is_empty() {
        options = options.channel_password(config.channel_password.clone());
    }

    let mut con = options
        .connect()
        .context("Failed to start TS3 client connection")?;
    wait_until_connected(&mut con).await?;
    c2s::OutChannelSubscribeAllMessage::new()
        .send(&mut con)
        .context("Failed to subscribe native Guest bridge to visible channels")?;

    let mut send_audio_mode = config.send_audio_mode;
    if send_audio_mode == SendAudioMode::Disabled && unsafe_ts3_c2s_requested() {
        emit_status(
            "ts3-send-audio-blocked",
            "Browser-to-TS3 audio sending is blocked in the default build. Even experimental silence frames crashed official TS3 clients; keep BRIDGE_TS3_SEND_AUDIO=0.".to_string(),
        )?;
    }
    if send_audio_mode == SendAudioMode::Disabled && ts3_bot_mode_requested() {
        emit_status(
            "ts3-bot-mode-blocked",
            "Music-bot-style browser-to-TS3 sending was requested but is not enabled. Set BRIDGE_ENABLE_TS3_BOT_MODE=1 only in a private test channel.".to_string(),
        )?;
    }

    if send_audio_mode != SendAudioMode::Disabled {
        let required_codec = match send_audio_mode {
            SendAudioMode::BotTranscode => config.bot_audio.codec,
            _ => CodecType::OpusVoice,
        };
        match config.channel_codec {
            Some(codec) if codec == required_codec => {}
            Some(codec) => {
                emit_status(
                    "ts3-send-audio-disabled",
                    format!(
                        "Browser-to-TS3 audio was requested, but channel codec {:?} does not match required codec {:?}. Change BRIDGE_TS3_BOT_CODEC/channel codec or leave BRIDGE_TS3_SEND_AUDIO=0.",
                        codec, required_codec
                    ),
                )?;
                send_audio_mode = SendAudioMode::Disabled;
            }
            None => {
                emit_status(
                    "ts3-send-audio-disabled",
                    "Browser-to-TS3 audio was requested, but the channel codec could not be verified. Leave BRIDGE_TS3_SEND_AUDIO=0 for normal use.".to_string(),
                )?;
                send_audio_mode = SendAudioMode::Disabled;
            }
        }
    }

    emit_status(
        "ts3-connected",
        format!(
            "Native TS3 bridge connected as {} to {}:{}. Browser-to-TS3 audio send is {}.",
            config.nickname,
            config.host,
            config.port,
            send_audio_mode.label()
        ),
    )?;
    if send_audio_mode == SendAudioMode::BotTranscode {
        emit_status(
            "ts3-bot-mode-config",
            format!(
                "Bot sender config: codec={:?}, startup_mute={}ms, idle_end={}, vad_threshold={:.4}.",
                config.bot_audio.codec,
                config.bot_audio.startup_mute.as_millis(),
                config.bot_audio.idle_end.map(|value| format!("{}ms", value.as_millis())).unwrap_or_else(|| "disabled".to_string()),
                config.bot_audio.vad_threshold
            ),
        )?;
    }

    let (stdin_tx, mut stdin_rx) = mpsc::unbounded_channel();
    spawn_stdin_reader(stdin_tx);

    let transcoder_config = AudioTranscoderConfig::from_mode(send_audio_mode, config.bot_audio);
    let mut transcoder =
        AudioTranscoder::new(transcoder_config).context("Failed to initialize Opus transcoder")?;
    let mut browser_audio_output = BrowserAudioOutput::from_env()?;
    let audio_output_device_name = browser_audio_output
        .as_ref()
        .map(|output| output.device_name().to_string());
    if let Some(output) = &browser_audio_output {
        emit_status(
            "browser-audio-output-ready",
            format!(
                "Browser microphone audio will be played to Windows output device: {}",
                output.device_name()
            ),
        )?;
    }
    let mut warned_audio_disabled = false;
    let mut warned_audio_output = false;
    let mut warned_audio_output_error = false;
    let mut warned_raw_audio = false;
    let mut warned_transcode_error = false;
    let mut warned_bot_audio = false;
    let mut warned_bot_startup_mute = false;
    let mut warned_bot_audio_end = false;
    let mut audio_end_tick = tokio::time::interval(Duration::from_millis(100));
    let mut ts3_mix_tick = tokio::time::interval_at(
        tokio::time::Instant::now() + Duration::from_millis(20),
        Duration::from_millis(20),
    );
    ts3_mix_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut pending_channel_moves = HashMap::<MessageHandle, u64>::new();
    let mut ts3_audio_mixer = Ts3BrowserAudioMixer::new()?;
    let (ts3_audio_tx, mut ts3_audio_rx) = mpsc::unbounded_channel::<InAudioBuf>();

    loop {
        let events = con.events().try_for_each(|event| {
            handle_ts3_event(event, &mut pending_channel_moves, &ts3_audio_tx)
        });
        tokio::select! {
            input = stdin_rx.recv() => {
                match input {
                    Some(Ok(InMessage::Stop)) | None => {
                        break;
                    }
                    Some(Ok(InMessage::ChannelMove { channel_id, channel_password })) => {
                        let handle = request_channel_move(&mut con, channel_id, &channel_password)?;
                        pending_channel_moves.insert(handle, channel_id);
                        emit_status(
                            "ts3-channel-move-requested",
                            format!("Native Guest bridge requested direct channel switch to {channel_id}."),
                        )?;
                    }
                    Some(Ok(InMessage::ClientMute { input_muted, output_muted })) => {
                        if input_muted.is_none() && output_muted.is_none() {
                            continue;
                        }
                        update_client_mute(&mut con, input_muted, output_muted)?;
                        emit_status(
                            "ts3-client-mute-updated",
                            format!("Native Guest bridge mute state updated: input_muted={input_muted:?} output_muted={output_muted:?}."),
                        )?;
                    }
                    Some(Ok(InMessage::ClientVolume { client_id, volume_db })) => {
                        let value = ts3_audio_mixer.set_volume(client_id, volume_db);
                        emit_status(
                            "ts3-client-volume-updated",
                            format!("Native TS3 client volume updated: client_id={client_id} volume_db={value:.1}."),
                        )?;
                    }
                    Some(Ok(InMessage::BrowserRtp { sequence_number, payload, .. })) => {
                        let payload_bytes = base64::engine::general_purpose::STANDARD
                            .decode(payload)
                            .context("Invalid base64 browser RTP payload")?;
                        if payload_bytes.is_empty() {
                            continue;
                        }

                        stats.browser_rtp_packets += 1;
                        stats.browser_rtp_bytes += payload_bytes.len() as u64;

                        if let Some(output) = browser_audio_output.as_mut() {
                            match output.handle_opus_payload(&payload_bytes) {
                                Ok(samples) => {
                                    if samples > 0 && !warned_audio_output {
                                        warned_audio_output = true;
                                        emit_status(
                                            "browser-audio-output-active",
                                            format!(
                                                "Browser microphone audio is being played to Windows output device: {}",
                                                output.device_name()
                                            ),
                                        )?;
                                    }
                                }
                                Err(error) => {
                                    if !warned_audio_output_error {
                                        warned_audio_output_error = true;
                                        emit_status(
                                            "browser-audio-output-error",
                                            format!("Browser audio output failed; dropping packet: {error}"),
                                        )?;
                                    }
                                }
                            }
                        }

                        match send_audio_mode {
                            SendAudioMode::Disabled => {
                                if !warned_audio_disabled {
                                    warned_audio_disabled = true;
                                    let message = if let Some(device_name) =
                                        audio_output_device_name.as_deref()
                                    {
                                        format!(
                                            "Browser audio reached native bridge. Direct tsclientlib TS3 sending is disabled for safety; audio is being sent to Windows output device {device_name}. Route that device into the official TS3 client's capture device."
                                        )
                                    } else {
                                        "Browser audio reached native bridge, but forwarding to TS3 is disabled for safety. The current tsclientlib C2S audio path is not safe for official TS3 clients.".to_string()
                                    };
                                    emit_status("ts3-send-audio-disabled", message)?;
                                }
                                if stats.browser_rtp_packets % 250 == 0 {
                                    emit_stats(&stats)?;
                                }
                                continue;
                            }
                            SendAudioMode::Silence => {
                                match transcoder.send_silence(&mut con) {
                                    Ok(sent) => {
                                        if sent > 0 && stats.browser_rtp_packets == 1 {
                                            emit_status(
                                                "ts3-sending-silence",
                                                "Native bridge is sending experimental TS3 Opus silence frames.".to_string(),
                                            )?;
                                        }
                                    }
                                    Err(error) => {
                                        if !warned_transcode_error {
                                            warned_transcode_error = true;
                                            emit_status(
                                                "ts3-transcode-error",
                                                format!("TS3 silence encode failed; dropping packet: {error}"),
                                            )?;
                                        }
                                        continue;
                                    }
                                }
                            }
                            SendAudioMode::Raw => {
                                if !warned_raw_audio {
                                    warned_raw_audio = true;
                                    emit_status(
                                        "ts3-raw-audio-warning",
                                        "Raw browser Opus passthrough is enabled. This mode is unsafe and can crash TS3 clients.".to_string(),
                                    )?;
                                }

                                let _ = sequence_number;
                                send_ts3_opus_packet(&mut con, &payload_bytes)
                                    .context("Failed to send raw browser audio to TS3")?;
                            }
                            SendAudioMode::BotTranscode => {
                                if transcoder.startup_mute_active() {
                                    if !warned_bot_startup_mute {
                                        warned_bot_startup_mute = true;
                                        emit_status(
                                            "ts3-bot-startup-muted",
                                            format!(
                                                "Bot sender is holding browser-to-TS3 audio for {}ms after join to let official TS3 clients settle.",
                                                transcoder.startup_mute_remaining_ms()
                                            ),
                                        )?;
                                    }
                                    transcoder.drop_pending_audio();
                                    continue;
                                }

                                match transcoder.send_bot_transcoded(&mut con, &payload_bytes) {
                                    Ok(sent) => {
                                        if sent > 0 && !warned_bot_audio {
                                            warned_bot_audio = true;
                                            emit_status(
                                                "ts3-bot-audio-active",
                                                format!(
                                                    "Native bridge is sending music-bot-style {:?} audio to TS3.",
                                                    transcoder.codec()
                                                ),
                                            )?;
                                        }
                                    }
                                    Err(error) => {
                                        if !warned_transcode_error {
                                            warned_transcode_error = true;
                                            emit_status(
                                                "ts3-transcode-error",
                                                format!("Music-bot-style audio transcode failed; dropping invalid packet: {error}"),
                                            )?;
                                        }
                                        continue;
                                    }
                                }
                            }
                            SendAudioMode::Transcode => {
                                match transcoder.send_transcoded(&mut con, &payload_bytes) {
                                    Ok(sent) => {
                                        if sent > 0 && stats.browser_rtp_packets == 1 {
                                            emit_status(
                                                "ts3-sending-browser-audio",
                                                "Native bridge is transcoding browser Opus audio and sending TS3 Opus Voice.".to_string(),
                                            )?;
                                        }
                                    }
                                    Err(error) => {
                                        if !warned_transcode_error {
                                            warned_transcode_error = true;
                                            emit_status(
                                                "ts3-transcode-error",
                                                format!("Browser audio transcode failed; dropping invalid packet: {error}"),
                                            )?;
                                        }
                                        continue;
                                    }
                                }
                            }
                        };

                        if stats.browser_rtp_packets % 250 == 0 {
                            emit_stats(&stats)?;
                        }
                    }
                    Some(Err(error)) => {
                        bail!(error);
                    }
                }
            }
            _ = tokio::signal::ctrl_c() => {
                break;
            }
            _ = audio_end_tick.tick(), if send_audio_mode == SendAudioMode::BotTranscode => {
                if transcoder.maybe_end_stream(&mut con)? {
                    if !warned_bot_audio_end {
                        warned_bot_audio_end = true;
                        emit_status(
                            "ts3-bot-audio-ended",
                            "Music-bot-style TS3 audio stream ended after browser silence.".to_string(),
                        )?;
                    }
                }
            }
            _ = ts3_mix_tick.tick() => {
                while let Ok(packet) = ts3_audio_rx.try_recv() {
                    ts3_audio_mixer.enqueue(packet);
                }
                if let Some(mixed_payload) = ts3_audio_mixer.mix_next_frame()? {
                    emit_ts3_audio_to_browser(&mixed_payload)?;
                    stats.ts3_audio_packets += 1;
                    stats.ts3_audio_bytes += mixed_payload.len() as u64;

                    if stats.ts3_audio_packets == 1 {
                        emit_status(
                            "ts3-receiving-audio",
                            "Native bridge is mixing TS3 speakers at a fixed 20 ms cadence and forwarding audio to the browser.".to_string(),
                        )?;
                    }
                    if stats.ts3_audio_packets % 250 == 0 {
                        emit_stats(&stats)?;
                    }
                }
            }
            result = events => {
                result.context("TS3 event stream failed")?;
                bail!("Disconnected from TS3 server.");
            }
        }
    }

    transcoder.end_stream(&mut con).ok();
    con.disconnect(DisconnectOptions::new()).ok();
    con.events().for_each(|_| async {}).await;

    emit_status(
        "native-bridge-stopped",
        "Native TS3 bridge stopped.".to_string(),
    )?;
    Ok(())
}

#[derive(Debug, Clone, Copy)]
struct AudioTranscoderConfig {
    codec: CodecType,
    output_channels: usize,
    idle_end: Option<Duration>,
    startup_mute: Duration,
    vad_threshold: f32,
}

impl AudioTranscoderConfig {
    fn from_mode(mode: SendAudioMode, bot_audio: BotAudioConfig) -> Self {
        match mode {
            SendAudioMode::BotTranscode => Self::from_codec(
                bot_audio.codec,
                bot_audio.idle_end,
                bot_audio.startup_mute,
                bot_audio.vad_threshold,
            ),
            _ => Self::from_codec(
                CodecType::OpusVoice,
                Some(Duration::from_millis(900)),
                Duration::ZERO,
                0.0,
            ),
        }
    }

    fn from_codec(
        codec: CodecType,
        idle_end: Option<Duration>,
        startup_mute: Duration,
        vad_threshold: f32,
    ) -> Self {
        let output_channels = match codec {
            CodecType::OpusMusic => 2,
            _ => 1,
        };
        Self {
            codec,
            output_channels,
            idle_end,
            startup_mute,
            vad_threshold,
        }
    }
}

struct AudioTranscoder {
    decoder: Decoder,
    encoder: Encoder,
    codec: CodecType,
    output_channels: usize,
    decode_buffer: Vec<f32>,
    frame_buffer: Vec<f32>,
    pending_samples: Vec<f32>,
    silence_frame: Vec<f32>,
    encode_buffer: Vec<u8>,
    stream_open: bool,
    created_at: Instant,
    last_audio_sent_at: Option<Instant>,
    idle_end: Option<Duration>,
    startup_mute: Duration,
    vad_threshold: f32,
}

impl AudioTranscoder {
    fn new(config: AudioTranscoderConfig) -> Result<Self> {
        let decoder = Decoder::new(SampleRate::Hz48000, Channels::Stereo)
            .context("Failed to create browser Opus decoder")?;
        let encoder_channels = match config.output_channels {
            2 => Channels::Stereo,
            _ => Channels::Mono,
        };
        let application = match config.codec {
            CodecType::OpusMusic => Application::Audio,
            _ => Application::Voip,
        };
        let mut encoder = Encoder::new(SampleRate::Hz48000, encoder_channels, application)
            .context("Failed to create TS3 Opus encoder")?;
        let signal = match config.codec {
            CodecType::OpusMusic => Signal::Music,
            _ => Signal::Voice,
        };
        encoder.set_signal(signal).ok();
        encoder.set_bitrate(Bitrate::Auto).ok();

        let frame_len = TS3_OPUS_FRAME_SAMPLES * config.output_channels;

        Ok(Self {
            decoder,
            encoder,
            codec: config.codec,
            output_channels: config.output_channels,
            decode_buffer: vec![0.0; 5760 * 2],
            frame_buffer: Vec::with_capacity(5760 * config.output_channels),
            pending_samples: Vec::with_capacity(5760 * config.output_channels),
            silence_frame: vec![0.0; frame_len],
            encode_buffer: vec![0; 4096],
            stream_open: false,
            created_at: Instant::now(),
            last_audio_sent_at: None,
            idle_end: config.idle_end,
            startup_mute: config.startup_mute,
            vad_threshold: config.vad_threshold,
        })
    }

    fn codec(&self) -> CodecType {
        self.codec
    }

    fn frame_len(&self) -> usize {
        TS3_OPUS_FRAME_SAMPLES * self.output_channels
    }

    fn startup_mute_active(&self) -> bool {
        self.created_at.elapsed() < self.startup_mute
    }

    fn startup_mute_remaining_ms(&self) -> u128 {
        self.startup_mute
            .saturating_sub(self.created_at.elapsed())
            .as_millis()
    }

    fn drop_pending_audio(&mut self) {
        self.pending_samples.clear();
    }

    fn send_transcoded(
        &mut self,
        con: &mut tsclientlib::Connection,
        opus_payload: &[u8],
    ) -> Result<usize> {
        self.queue_browser_payload(opus_payload)?;
        self.send_pending_frames(con, false)
    }

    fn send_bot_transcoded(
        &mut self,
        con: &mut tsclientlib::Connection,
        opus_payload: &[u8],
    ) -> Result<usize> {
        self.queue_browser_payload(opus_payload)?;
        self.send_pending_frames(con, true)
    }

    fn queue_browser_payload(&mut self, opus_payload: &[u8]) -> Result<()> {
        let samples_per_channel = self
            .decoder
            .decode_float(Some(opus_payload), &mut self.decode_buffer[..], false)
            .context("Failed to decode browser Opus payload")?;

        if samples_per_channel == 0 {
            return Ok(());
        }

        self.frame_buffer.clear();
        self.frame_buffer
            .reserve(samples_per_channel * self.output_channels);
        for frame in self.decode_buffer[..samples_per_channel * 2].chunks_exact(2) {
            if self.output_channels == 2 {
                self.frame_buffer.push(frame[0].clamp(-1.0, 1.0));
                self.frame_buffer.push(frame[1].clamp(-1.0, 1.0));
            } else {
                let mixed = (frame[0] + frame[1]) * 0.5;
                self.frame_buffer.push(mixed.clamp(-1.0, 1.0));
            }
        }

        self.pending_samples.extend_from_slice(&self.frame_buffer);
        let frame_len = self.frame_len();
        if self.pending_samples.len() > frame_len * 50 {
            let drop_count = self.pending_samples.len() - frame_len * 10;
            self.pending_samples.drain(..drop_count);
        }

        Ok(())
    }

    fn send_pending_frames(
        &mut self,
        con: &mut tsclientlib::Connection,
        use_vad: bool,
    ) -> Result<usize> {
        let mut sent = 0usize;
        let frame_len = self.frame_len();
        while self.pending_samples.len() >= frame_len {
            let frame = &self.pending_samples[..frame_len];
            let should_send = !use_vad || frame_has_audio(frame, self.vad_threshold);
            if should_send {
                let encoded_len = encode_float_frame(
                    &self.encoder,
                    frame,
                    &mut self.encode_buffer,
                    self.output_channels,
                )?;
                send_ts3_opus_packet_with_codec(
                    con,
                    self.codec,
                    &self.encode_buffer[..encoded_len],
                )?;
                self.stream_open = true;
                self.last_audio_sent_at = Some(Instant::now());
                sent += 1;
            }
            self.pending_samples.drain(..frame_len);
        }

        Ok(sent)
    }

    fn send_silence(&mut self, con: &mut tsclientlib::Connection) -> Result<usize> {
        let encoded_len = encode_float_frame(
            &self.encoder,
            &self.silence_frame,
            &mut self.encode_buffer,
            self.output_channels,
        )?;
        send_ts3_opus_packet_with_codec(con, self.codec, &self.encode_buffer[..encoded_len])?;
        self.stream_open = true;
        self.last_audio_sent_at = Some(Instant::now());
        Ok(1)
    }

    fn maybe_end_stream(&mut self, con: &mut tsclientlib::Connection) -> Result<bool> {
        if !self.stream_open {
            return Ok(false);
        }
        let Some(idle_end) = self.idle_end else {
            return Ok(false);
        };
        let Some(last_audio_sent_at) = self.last_audio_sent_at else {
            return Ok(false);
        };
        if last_audio_sent_at.elapsed() < idle_end {
            return Ok(false);
        }
        self.end_stream(con)?;
        Ok(true)
    }

    fn end_stream(&mut self, con: &mut tsclientlib::Connection) -> Result<()> {
        if !self.stream_open {
            return Ok(());
        }
        self.pending_samples.clear();
        send_ts3_opus_packet_with_codec(con, self.codec, &[])?;
        self.stream_open = false;
        self.last_audio_sent_at = None;
        Ok(())
    }
}

/// Decodes and jitters each TS3 speaker independently, then emits one mixed
/// 20 ms Opus frame. Multiple independent Opus streams must never be
/// interleaved on the single WebRTC SSRC used by the browser.
struct Ts3BrowserAudioMixer {
    volumes: HashMap<u16, f32>,
    active_speakers: HashSet<u16>,
    audio_handler: AudioHandler<u16>,
    encoder: Encoder,
    handler_buffer: Vec<f32>,
    mix_buffer: Vec<f32>,
    encode_buffer: Vec<u8>,
    dropped_packets: u64,
}

impl Ts3BrowserAudioMixer {
    fn new() -> Result<Self> {
        let mut encoder = Encoder::new(SampleRate::Hz48000, Channels::Mono, Application::Voip)
            .context("Failed to create TS3 browser mixer Opus encoder")?;
        encoder.set_signal(Signal::Voice).ok();
        encoder.set_bitrate(Bitrate::Auto).ok();

        Ok(Self {
            volumes: HashMap::new(),
            active_speakers: HashSet::new(),
            audio_handler: AudioHandler::new(slog::Logger::root(slog::Discard, o!())),
            encoder,
            handler_buffer: vec![0.0; TS3_OPUS_FRAME_SAMPLES * 2],
            mix_buffer: vec![0.0; TS3_OPUS_FRAME_SAMPLES],
            encode_buffer: vec![0; 4096],
            dropped_packets: 0,
        })
    }

    fn set_volume(&mut self, client_id: u16, volume_db: f32) -> f32 {
        let volume_db = volume_db.clamp(-20.0, 20.0);
        self.volumes.insert(client_id, volume_db);
        volume_db
    }

    fn enqueue(&mut self, packet: InAudioBuf) {
        let audio = packet.data().data();
        let (client_id, codec, is_empty) = match audio {
            AudioData::S2C {
                from, codec, data, ..
            }
            | AudioData::S2CWhisper {
                from, codec, data, ..
            } => (*from, *codec, data.len() <= 1),
            _ => return,
        };

        if !matches!(codec, CodecType::OpusVoice | CodecType::OpusMusic) {
            self.dropped_packets += 1;
            return;
        }

        match self.audio_handler.handle_packet(client_id, packet) {
            Ok(started) => {
                if started.is_some() || !is_empty {
                    self.active_speakers.insert(client_id);
                }
            }
            Err(_) => {
                // Late, duplicate and overfull packets are expected under UDP
                // jitter. AudioHandler performs PLC; one bad packet must not
                // terminate the bridge process.
                self.dropped_packets += 1;
            }
        }
    }

    fn mix_next_frame(&mut self) -> Result<Option<Vec<u8>>> {
        if self.active_speakers.is_empty() {
            return Ok(None);
        }

        self.handler_buffer.fill(0.0);
        self.mix_buffer.fill(0.0);
        let volumes = &self.volumes;
        let mix_buffer = &mut self.mix_buffer;

        let ended = self.audio_handler.fill_buffer_with_proc(
            &mut self.handler_buffer,
            |client_id, samples| {
                let gain = 10_f32.powf(volumes.get(client_id).copied().unwrap_or(0.0) / 20.0);
                for (target, frame) in mix_buffer.iter_mut().zip(samples.chunks_exact(2)) {
                    *target += (frame[0] + frame[1]) * 0.5 * gain;
                }
            },
        );

        for client_id in ended {
            self.active_speakers.remove(&client_id);
        }

        // Preserve relative speaker levels and only scale when the sum would
        // clip. This avoids the crackle caused by hard clipping during overlap.
        let peak = self
            .mix_buffer
            .iter()
            .fold(0.0_f32, |value, sample| value.max(sample.abs()));
        if peak > 0.98 {
            let scale = 0.98 / peak;
            for sample in &mut self.mix_buffer {
                *sample *= scale;
            }
        }

        let encoded = self
            .encoder
            .encode_float(&self.mix_buffer, &mut self.encode_buffer)
            .context("Failed to encode mixed TS3 audio for browser playback")?;
        Ok(Some(self.encode_buffer[..encoded].to_vec()))
    }
}

struct BrowserAudioOutput {
    decoder: Decoder,
    decode_buffer: Vec<f32>,
    mono_buffer: Vec<f32>,
    sink: AudioOutputSink,
}

impl BrowserAudioOutput {
    fn from_env() -> Result<Option<Self>> {
        if !browser_audio_output_enabled() {
            return Ok(None);
        }

        let device_filter = env::var("BRIDGE_AUDIO_OUTPUT_DEVICE").unwrap_or_default();
        let sink = AudioOutputSink::new(device_filter.trim())?;
        let decoder = Decoder::new(SampleRate::Hz48000, Channels::Stereo)
            .context("Failed to create browser audio output decoder")?;

        Ok(Some(Self {
            decoder,
            decode_buffer: vec![0.0; 5760 * 2],
            mono_buffer: Vec::with_capacity(5760),
            sink,
        }))
    }

    fn device_name(&self) -> &str {
        &self.sink.device_name
    }

    fn handle_opus_payload(&mut self, opus_payload: &[u8]) -> Result<usize> {
        let samples_per_channel = self
            .decoder
            .decode_float(Some(opus_payload), &mut self.decode_buffer[..], false)
            .context("Failed to decode browser Opus for audio output")?;

        if samples_per_channel == 0 {
            return Ok(0);
        }

        self.mono_buffer.clear();
        self.mono_buffer.reserve(samples_per_channel);
        for frame in self.decode_buffer[..samples_per_channel * 2].chunks_exact(2) {
            let mixed = (frame[0] + frame[1]) * 0.5;
            self.mono_buffer.push(mixed.clamp(-1.0, 1.0));
        }

        self.sink.push_samples(&self.mono_buffer);
        Ok(self.mono_buffer.len())
    }
}

fn browser_audio_output_enabled() -> bool {
    matches!(
        env::var("BRIDGE_BROWSER_AUDIO_OUTPUT")
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase()
            .as_str(),
        "1" | "true" | "yes" | "on" | "device" | "wasapi"
    )
}

struct AudioOutputSink {
    device_name: String,
    queue: Arc<Mutex<VecDeque<f32>>>,
    _stream: Stream,
}

impl AudioOutputSink {
    fn new(device_filter: &str) -> Result<Self> {
        let host = cpal::default_host();
        let device = select_output_device(&host, device_filter)?;
        let device_name = device
            .name()
            .unwrap_or_else(|_| "Unknown output device".to_string());
        let supported_config = device
            .default_output_config()
            .with_context(|| format!("Failed to read default output config for {device_name}"))?;
        let sample_rate = supported_config.sample_rate().0;
        let channels = usize::from(supported_config.channels());

        if sample_rate != 48_000 {
            bail!(
                "Output device {device_name} uses {sample_rate} Hz. Configure the virtual audio device to 48000 Hz."
            );
        }
        if channels == 0 {
            bail!("Output device {device_name} reports zero channels");
        }

        let queue = Arc::new(Mutex::new(VecDeque::with_capacity(48_000)));
        let config = supported_config.config();
        let stream = build_output_stream(
            &device,
            supported_config.sample_format(),
            &config,
            channels,
            queue.clone(),
        )
        .with_context(|| format!("Failed to open output stream for {device_name}"))?;
        stream
            .play()
            .with_context(|| format!("Failed to start output stream for {device_name}"))?;

        Ok(Self {
            device_name,
            queue,
            _stream: stream,
        })
    }

    fn push_samples(&self, samples: &[f32]) {
        const MAX_QUEUED_SAMPLES: usize = 48_000 * 2;
        let mut queue = self.queue.lock().expect("audio output queue poisoned");
        let overflow = queue
            .len()
            .saturating_add(samples.len())
            .saturating_sub(MAX_QUEUED_SAMPLES);
        if overflow > 0 {
            let drop_count = overflow.min(queue.len());
            queue.drain(..drop_count);
        }
        queue.extend(samples.iter().copied());
    }
}

fn select_output_device(host: &cpal::Host, device_filter: &str) -> Result<cpal::Device> {
    let filter = device_filter.trim().to_ascii_lowercase();
    if filter.is_empty() {
        return host
            .default_output_device()
            .context("No default Windows output device is available");
    }

    for device in host
        .output_devices()
        .context("Failed to enumerate Windows output devices")?
    {
        let name = device.name().unwrap_or_default();
        if name.to_ascii_lowercase().contains(&filter) {
            return Ok(device);
        }
    }

    bail!("No Windows output device matched BRIDGE_AUDIO_OUTPUT_DEVICE={device_filter}");
}

fn build_output_stream(
    device: &cpal::Device,
    sample_format: SampleFormat,
    config: &cpal::StreamConfig,
    channels: usize,
    queue: Arc<Mutex<VecDeque<f32>>>,
) -> Result<Stream> {
    let err_fn = |error| {
        let _ = emit_status(
            "browser-audio-output-error",
            format!("Windows audio output stream error: {error}"),
        );
    };

    match sample_format {
        SampleFormat::F32 => {
            let output_queue = queue.clone();
            device
                .build_output_stream(
                    config,
                    move |data: &mut [f32], _| write_output_f32(data, channels, &output_queue),
                    err_fn,
                    None,
                )
                .context("Failed to build f32 output stream")
        }
        SampleFormat::I16 => {
            let output_queue = queue.clone();
            device
                .build_output_stream(
                    config,
                    move |data: &mut [i16], _| write_output_i16(data, channels, &output_queue),
                    err_fn,
                    None,
                )
                .context("Failed to build i16 output stream")
        }
        SampleFormat::U16 => {
            let output_queue = queue.clone();
            device
                .build_output_stream(
                    config,
                    move |data: &mut [u16], _| write_output_u16(data, channels, &output_queue),
                    err_fn,
                    None,
                )
                .context("Failed to build u16 output stream")
        }
        _ => bail!("Unsupported output sample format: {sample_format:?}"),
    }
}

fn write_output_f32(output: &mut [f32], channels: usize, queue: &Arc<Mutex<VecDeque<f32>>>) {
    let mut queue = queue.lock().expect("audio output queue poisoned");
    for frame in output.chunks_mut(channels) {
        let sample = queue.pop_front().unwrap_or(0.0);
        for value in frame {
            *value = sample;
        }
    }
}

fn write_output_i16(output: &mut [i16], channels: usize, queue: &Arc<Mutex<VecDeque<f32>>>) {
    let mut queue = queue.lock().expect("audio output queue poisoned");
    for frame in output.chunks_mut(channels) {
        let sample = f32_to_i16(queue.pop_front().unwrap_or(0.0));
        for value in frame {
            *value = sample;
        }
    }
}

fn write_output_u16(output: &mut [u16], channels: usize, queue: &Arc<Mutex<VecDeque<f32>>>) {
    let mut queue = queue.lock().expect("audio output queue poisoned");
    for frame in output.chunks_mut(channels) {
        let sample = f32_to_u16(queue.pop_front().unwrap_or(0.0));
        for value in frame {
            *value = sample;
        }
    }
}

fn f32_to_i16(sample: f32) -> i16 {
    (sample.clamp(-1.0, 1.0) * f32::from(i16::MAX)).round() as i16
}

fn f32_to_u16(sample: f32) -> u16 {
    ((sample.clamp(-1.0, 1.0) * 0.5 + 0.5) * f32::from(u16::MAX)).round() as u16
}

const TS3_OPUS_FRAME_SAMPLES: usize = 960;

fn frame_has_audio(frame: &[f32], threshold: f32) -> bool {
    threshold <= 0.0 || frame.iter().any(|sample| sample.abs() >= threshold)
}

fn encode_float_frame(
    encoder: &Encoder,
    frame: &[f32],
    output: &mut [u8],
    channels: usize,
) -> Result<usize> {
    let expected_samples = TS3_OPUS_FRAME_SAMPLES * channels;
    if frame.len() != expected_samples {
        bail!("TS3 Opus frame must be exactly {expected_samples} interleaved samples");
    }
    encoder
        .encode_float(frame, output)
        .context("Failed to encode TS3 Opus frame")
}

fn send_ts3_opus_packet(con: &mut tsclientlib::Connection, data: &[u8]) -> Result<()> {
    send_ts3_opus_packet_with_codec(con, CodecType::OpusVoice, data)
}

fn send_ts3_opus_packet_with_codec(
    con: &mut tsclientlib::Connection,
    codec: CodecType,
    data: &[u8],
) -> Result<()> {
    let packet = OutAudio::new(&AudioData::C2S { id: 0, codec, data });
    con.send_audio(packet)
        .context("Failed to send Opus packet to TS3")
}

fn request_channel_move(
    con: &mut Connection,
    channel_id: u64,
    channel_password: &str,
) -> Result<MessageHandle> {
    if channel_id == 0 {
        bail!("Target channel id is empty.");
    }

    let own_client = con.get_state()?.own_client;
    let encoded_password = if channel_password.is_empty() {
        None
    } else {
        Some(encode_password(channel_password.as_bytes()).into())
    };
    c2s::OutClientMovePart {
        client_id: own_client,
        channel_id: ChannelId(channel_id),
        channel_password: encoded_password,
    }
    .send_with_result(con)
    .context("Failed to request direct TS3 channel switch")
}

fn update_client_mute(
    con: &mut Connection,
    input_muted: Option<bool>,
    output_muted: Option<bool>,
) -> Result<()> {
    c2s::OutClientUpdatePart {
        name: None,
        input_muted,
        output_muted,
        is_away: None,
        away_message: None,
        input_hardware_enabled: None,
        output_hardware_enabled: None,
        is_channel_commander: None,
        avatar_hash: None,
        phonetic_name: None,
        talk_power_request: None,
        talk_power_request_message: None,
        is_recording: None,
        badges: None,
    }
    .send(con)
    .context("Failed to synchronize TS3 client mute state")
}

async fn wait_until_connected(con: &mut tsclientlib::Connection) -> Result<()> {
    let result = con
        .events()
        .try_filter(|event| futures::future::ready(matches!(event, StreamItem::BookEvents(_))))
        .next()
        .await;

    match result {
        Some(Ok(_)) => Ok(()),
        Some(Err(error)) => Err(error).context("TS3 connection failed before first server state"),
        None => bail!("TS3 connection ended before first server state"),
    }
}

fn handle_ts3_event(
    event: StreamItem,
    pending_channel_moves: &mut HashMap<MessageHandle, u64>,
    audio_sender: &mpsc::UnboundedSender<InAudioBuf>,
) -> futures::future::Ready<std::result::Result<(), tsclientlib::Error>> {
    if let StreamItem::MessageResult(handle, result) = &event {
        if let Some(channel_id) = pending_channel_moves.remove(handle) {
            let status = match result {
                Ok(()) => emit_status(
                    "ts3-channel-move-accepted",
                    format!("TS3 accepted the Guest bridge channel switch to {channel_id}."),
                ),
                Err(error) => emit_status(
                    "ts3-channel-move-rejected",
                    format!(
                        "TS3 rejected the Guest bridge channel switch to {channel_id}: {error}"
                    ),
                ),
            };
            let _ = status;
        }
    }

    if let StreamItem::Audio(packet) = event {
        let _ = audio_sender.send(packet);
    }

    futures::future::ready(Ok(()))
}

fn emit_ts3_audio_to_browser(opus_payload: &[u8]) -> Result<()> {
    let payload = base64::engine::general_purpose::STANDARD.encode(opus_payload);
    emit(&OutMessage {
        message_type: "ts3Opus",
        state: Some("ts3-audio-mixed"),
        message: None,
        payload: Some(&payload),
        sequence_number: None,
        timestamp: None,
        marker: None,
        payload_type: Some(111),
        rtp_packets: None,
        rtp_bytes: None,
        uptime_ms: None,
    })
}

fn spawn_stdin_reader(sender: mpsc::UnboundedSender<Result<InMessage, String>>) {
    thread::spawn(move || {
        for line in io::stdin().lock().lines() {
            let line = match line {
                Ok(line) => line,
                Err(error) => {
                    let _ = sender.send(Err(format!("Failed to read bridge stdin: {error}")));
                    return;
                }
            };

            if line.trim().is_empty() {
                continue;
            }

            let message = serde_json::from_str::<InMessage>(&line)
                .map_err(|error| format!("Invalid bridge stdin JSON: {error}"));

            if sender.send(message).is_err() {
                return;
            }
        }
    });
}

fn emit_status(state: &'static str, message: String) -> Result<()> {
    emit(&OutMessage {
        message_type: "status",
        state: Some(state),
        message: Some(message),
        payload: None,
        sequence_number: None,
        timestamp: None,
        marker: None,
        payload_type: None,
        rtp_packets: None,
        rtp_bytes: None,
        uptime_ms: None,
    })
}

fn emit_stats(stats: &Stats) -> Result<()> {
    emit(&OutMessage {
        message_type: "stats",
        state: Some("native-stats"),
        message: None,
        payload: None,
        sequence_number: None,
        timestamp: None,
        marker: None,
        payload_type: None,
        rtp_packets: Some(stats.browser_rtp_packets),
        rtp_bytes: Some(stats.browser_rtp_bytes),
        uptime_ms: stats
            .started_at
            .map(|started_at| started_at.elapsed().as_millis()),
    })
}

fn emit(message: &OutMessage<'_>) -> Result<()> {
    let mut stdout = io::stdout().lock();
    serde_json::to_writer(&mut stdout, message)?;
    stdout.write_all(b"\n")?;
    stdout.flush()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tsproto_packets::packets::Direction;

    fn incoming_voice_packet(client_id: u16, packet_id: u16, level: f32) -> InAudioBuf {
        let encoder = Encoder::new(SampleRate::Hz48000, Channels::Mono, Application::Voip)
            .expect("create speaker encoder");
        let frame = vec![level; TS3_OPUS_FRAME_SAMPLES];
        let mut encoded = vec![0; 4096];
        let len = encoder
            .encode_float(&frame, &mut encoded)
            .expect("encode speaker frame");
        let packet = OutAudio::new(&AudioData::S2C {
            id: packet_id,
            codec: CodecType::OpusVoice,
            from: client_id,
            data: &encoded[..len],
        });
        InAudioBuf::try_new(Direction::S2C, packet.into_vec()).expect("create incoming packet")
    }

    #[test]
    fn encodes_fixed_size_silence_frame() {
        let encoder = Encoder::new(SampleRate::Hz48000, Channels::Mono, Application::Voip)
            .expect("create encoder");
        let mut output = vec![0; 4096];
        let frame = vec![0.0; TS3_OPUS_FRAME_SAMPLES];

        let len = encode_float_frame(&encoder, &frame, &mut output, 1).expect("encode silence");

        assert!(len > 0);
        assert!(len < output.len());
    }

    #[test]
    fn encodes_fixed_size_stereo_music_frame() {
        let encoder = Encoder::new(SampleRate::Hz48000, Channels::Stereo, Application::Audio)
            .expect("create encoder");
        let mut output = vec![0; 4096];
        let frame = vec![0.0; TS3_OPUS_FRAME_SAMPLES * 2];

        let len =
            encode_float_frame(&encoder, &frame, &mut output, 2).expect("encode stereo silence");

        assert!(len > 0);
        assert!(len < output.len());
    }

    #[test]
    fn rejects_non_twenty_ms_frames() {
        let encoder = Encoder::new(SampleRate::Hz48000, Channels::Mono, Application::Voip)
            .expect("create encoder");
        let mut output = vec![0; 4096];
        let frame = vec![0.0; TS3_OPUS_FRAME_SAMPLES / 2];

        assert!(encode_float_frame(&encoder, &frame, &mut output, 1).is_err());
    }

    #[test]
    fn detects_audio_above_vad_threshold() {
        let mut frame = vec![0.0; TS3_OPUS_FRAME_SAMPLES];
        assert!(!frame_has_audio(&frame, 0.003));

        frame[128] = 0.004;
        assert!(frame_has_audio(&frame, 0.003));
    }

    #[test]
    fn mixes_three_speakers_into_one_twenty_ms_opus_packet() {
        let mut mixer = Ts3BrowserAudioMixer::new().expect("create TS3 browser mixer");
        mixer.enqueue(incoming_voice_packet(11, 1, 0.10));
        mixer.enqueue(incoming_voice_packet(12, 1, 0.15));
        mixer.enqueue(incoming_voice_packet(13, 1, 0.20));

        let payload = mixer
            .mix_next_frame()
            .expect("mix speakers")
            .expect("mixed payload");
        let mut decoder =
            Decoder::new(SampleRate::Hz48000, Channels::Mono).expect("create mixed stream decoder");
        let mut decoded = vec![0.0; 5760];
        let samples = decoder
            .decode_float(Some(&payload), &mut decoded, false)
            .expect("decode mixed payload");

        assert_eq!(samples, TS3_OPUS_FRAME_SAMPLES);
        assert_eq!(mixer.active_speakers.len(), 3);
    }
}
