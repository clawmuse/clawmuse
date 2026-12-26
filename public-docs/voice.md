---
title: Voice
description: Configure local-first ONNX or OpenAI speech models for dictation and hands-free voice mode in Paseo.
nav: Voice
order: 16
category: Features
---

# Voice

Paseo includes built-in voice support for dictating prompts into the composer and holding hands-free voice mode conversations with your coding environment.

Voice is local-first. You can run speech recognition and synthesis completely on your own machine with local ONNX models, configure OpenAI (or any OpenAI-compatible endpoint) per site, or use STEP Plan for speech recognition. For voice mode reasoning and orchestration, Paseo reuses any agent provider already installed and authenticated on your host.

## How voice works

- **Speech I/O:** dictation speech-to-text (`features.dictation.stt`) and voice mode listening (`features.voiceMode.stt`) each choose `local`, `openai`, or `stepfun` independently; voice mode speaking (`features.voiceMode.tts`) chooses `local` or `openai`.
- **Local speech runtime:** ONNX models executed on CPU by default.
- **Voice LLM orchestration:** a hidden agent session backed by your configured provider (`features.voiceMode.llm.provider` or `PASEO_VOICE_LLM_PROVIDER`), which accepts any valid configured provider ID on the host.
- **Voice output tool:** agents can also speak responses through the [`speak`](/docs/reference/mcp#speak) MCP tool.

Dictation is enabled by default. Voice mode stays off until you turn it on in **Settings → Host → Voice** or set `features.voiceMode.enabled` to `true`.

## Local speech

Local speech defaults to `parakeet-tdt-0.6b-v2-int8` for speech-to-text and `kokoro-en-v0_19` (`speakerId: 0`) for text-to-speech.

Missing models for enabled features download automatically at daemon startup into `$PASEO_HOME/models/local-speech`. Only missing files are downloaded. Open **Settings → Host → Voice** to inspect each local model's size and language coverage, or to download and delete models manually.

### Local STT models and language support

| Model ID                    | Languages                                  |
| --------------------------- | ------------------------------------------ |
| `parakeet-tdt-0.6b-v2-int8` | English only (default).                    |
| `parakeet-tdt-0.6b-v3-int8` | 25 European languages, automatic detection |
| `whisper-base`              | 99 languages                               |

The `language` field is passed to speech-to-text sessions for both providers. Local recognizers currently detect the spoken language themselves, so setting `language` does not expand a model's supported languages. Leave `features.dictation.stt.language` unset for automatic detection. When `features.voiceMode.stt.language` is omitted, Paseo uses the dictation language before falling back to `en`.

Default local configuration in `config.json`:

```json
{
  "version": 1,
  "features": {
    "dictation": {
      "stt": { "provider": "local", "model": "parakeet-tdt-0.6b-v2-int8" }
    },
    "voiceMode": {
      "llm": { "provider": "claude", "model": "haiku" },
      "stt": { "provider": "local", "model": "parakeet-tdt-0.6b-v2-int8" },
      "tts": { "provider": "local", "model": "kokoro-en-v0_19", "speakerId": 0 }
    }
  },
  "providers": {
    "local": {
      "modelsDir": "~/.paseo/models/local-speech"
    }
  }
}
```

For multilingual local dictation, select a multilingual model such as `parakeet-tdt-0.6b-v3-int8` or `whisper-base`:

```json
{
  "version": 1,
  "features": {
    "dictation": {
      "stt": { "provider": "local", "model": "parakeet-tdt-0.6b-v3-int8" }
    }
  }
}
```

## OpenAI speech

Set `provider` to `openai` and configure credentials inline at each site that uses it. Dictation, voice mode listening, and voice mode speaking each own their own `apiKey`, `baseUrl`, and `model`:

```json
{
  "version": 1,
  "features": {
    "dictation": {
      "stt": {
        "provider": "openai",
        "apiKey": "sk-...",
        "model": "gpt-4o-mini-transcribe"
      }
    },
    "voiceMode": {
      "enabled": true,
      "stt": {
        "provider": "openai",
        "apiKey": "sk-...",
        "baseUrl": "https://api.openai.com/v1",
        "model": "gpt-4o-transcribe",
        "language": "en"
      },
      "tts": {
        "provider": "openai",
        "apiKey": "sk-...",
        "model": "tts-1",
        "voice": "alloy"
      }
    }
  }
}
```

| Provider | Speech-to-text fields                                           | Text-to-speech fields                 |
| -------- | --------------------------------------------------------------- | ------------------------------------- |
| `local`  | `model`, `language`                                             | `model`, `speakerId`, `speed`         |
| `openai` | `apiKey`, `baseUrl`, `model`, `language`, `confidenceThreshold` | `apiKey`, `baseUrl`, `model`, `voice` |

Fields other than `provider` are optional; omit `model` to use the provider's default. OpenAI `model` and `voice` fields accept custom IDs for OpenAI-compatible servers. Saved API keys are write-only in the app.

A saved inline `apiKey` or `baseUrl` takes precedence over environment variables. Without saved inline values, speech-to-text checks `OPENAI_STT_API_KEY` and `OPENAI_STT_BASE_URL`, text-to-speech checks `OPENAI_TTS_API_KEY` and `OPENAI_TTS_BASE_URL`, and both fall back to `OPENAI_API_KEY` and `OPENAI_BASE_URL`. These credentials apply only to Paseo speech traffic.

Legacy `providers.openai` settings load automatically into OpenAI sites that lack inline values and migrate to the inline shape on the next save. A legacy key with no OpenAI site to receive it is dropped with a warning.

Under the configured OpenAI `baseUrl`, Paseo calls:

- Dictation STT: `/v1/audio/transcriptions`
- Voice mode STT: `/v1/audio/transcriptions`
- Voice mode TTS: `/v1/audio/speech`

## STEP Plan recognition

Open **Settings → Hosts → your host → Agents → Speech recognition** to choose a recognition service, its official or custom endpoint, a model, language, and API key. Existing local and OpenAI configurations remain available. Saved keys are never returned to the app; leave the key field blank to retain a saved key. Restart the host daemon yourself after saving.

For Chinese dictation with STEP Plan, choose `stepfun`, model `stepaudio-2.5-asr`, language `zh`, and the official endpoint `https://api.stepfun.com/step_plan/v1`. This sends audio to STEP. The dedicated Plan path uses subscription credits; `/v1` is the separate pay-as-you-go channel.

STEP Plan recognition uses `/audio/asr/sse`, which differs from the OpenAI transcription protocol. Changing an OpenAI base URL to STEP's URL is insufficient. See the [STEP Plan audio integration guide](https://platform.stepfun.com/docs/zh/step-plan/integrations/audio-api).

You can also set `features.dictation.stt.provider` to `stepfun` in `config.json`, with its model and language alongside it; place credentials in `providers.stepfun.apiKey` and the endpoint in `providers.stepfun.baseUrl`. `STEP_API_KEY` and `STEP_STT_BASE_URL` supply defaults when those credential fields are absent. Voice-mode recognition also accepts `stepfun`; its TTS and turn detection keep their existing providers.

During recording, the input stays visible and receives partial transcripts. Audio is recognized in short segments, so text appears after a segment and service processing. Stop to keep and edit the text, cancel to restore the previous draft, or send after the final transcript arrives.

## Transcription prompt

With the OpenAI provider (including compatible servers), Paseo sends no transcription prompt by default. Whisper-family models treat `prompt` as transcript context, so instruction text can distort output or bias the detected language. Omitting it does not prevent every hallucination on silence or background noise.

To bias OpenAI dictation toward project vocabulary, export `PASEO_DICTATION_TRANSCRIPTION_PROMPT` before starting the daemon from that shell. An empty or whitespace-only value is treated as unset. Local providers ignore this variable, and voice mode never sends a prompt.

```bash
export PASEO_DICTATION_TRANSCRIPTION_PROMPT="Vocabulary: Paseo, TypeScript."
```

## Live reload and environment overrides

Changes to `features.dictation.*` and `features.voiceMode.*` apply live when you save in **Settings → Host → Voice** or run `paseo reload`, unless a deployment environment variable overrides that path. Changing `providers.local.modelsDir` requires `paseo daemon restart`.

`PASEO_VOICE_LLM_PROVIDER` accepts any valid provider ID configured on the host, including built-in and custom providers. For the complete list of speech and voice environment variables, see [Environment variables](/docs/reference/configuration#environment-variables).

## Operational notes

Voice mode can launch and control agent sessions. Treat spoken prompts with the same care as typed agent instructions, especially when referencing working directories or destructive operations.
