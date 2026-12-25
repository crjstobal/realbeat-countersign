---
title: "RealBeat Countersign: make the caller prove it's really them"
published: false
tags: devchallenge, presagechallenge
---

*This is a submission for the [Presage SmartSpectra SDK Challenge: Round Two](https://dev.to/challenges/presage-2026-12-09)*

## What I Built

Your CFO is on a video call asking for an urgent transfer. The face and voice look right. Are they?

In 2024, a finance worker in Hong Kong [sent about $25 million](https://www.cnn.com/2024/02/04/asia/deepfake-cfo-scam-hong-kong-intl-hnk) after a video call where everyone else was a deepfake.

RealBeat Countersign gives you a second channel. You type what you are being asked to do, and the real person confirms that exact text on their own iPhone with a live pulse, two gestures on cue and Face ID. Your browser turns green or red.

A pulse alone is not enough, because a scammer has one too. So the pulse proves someone is there now, a Face ID key enrolled beforehand proves who, and App Attest proves the answer came from the real app on a real iPhone.

## Demo

{% embed VIDEO_URL %}

The left side is the verifier's browser and the right side is the iPhone app. The pulse, waveform and gestures come from a real person through the SmartSpectra SDK. Sped-up parts are labelled, a few screens are held so you can read them, and the narration is an AI voice from ElevenLabs.

## Code

{% embed https://github.com/crjstobal/realbeat-countersign %}

I built this with Claude Code. The README has the setup steps. There is no login: you enroll with Face ID on your own iPhone.

## How It Responds to Human Signals

- **Pulse rate** must be stable, with enough confidence, before anything else happens. It is checked again after the gestures.
- **The arterial pressure waveform** is drawn live, so you can see what the app is reading.
- **Blinks and expressions** answer two prompts, in a random order and at random moments. Only a change after the prompt counts: holding a smile from the start does not work.
- **Face validation** stops the check if the face leaves or a second one appears.

I use the Swift SDK with the front camera. `VitalsSession.swift` feeds the signals into `LivenessEngine.swift`, a small state machine with its own tests.

### What testing on a real iPhone changed

- **The wait looked like a bug.** The pulse is a 12-second average, so the first number takes about 15 seconds. My first version showed "-- bpm" meanwhile, and I thought it had failed. Now it says "Measuring your pulse" and asks you to hold still.
- **"Look surprised" had to go.** It failed when I tried it, so I kept the smile and the three blinks.
- **The gestures came too fast.** There is now a short random pause between them, and more time to do each one.

## Consent and Data Handling

- **Consent:** explicit opt-in at enrollment, iOS camera permission, and every check shows what is being confirmed before the camera starts.
- **On the phone:** video, pulse and expressions are processed locally and discarded when the check ends.
- **On my server (Cloudflare):** name, two public keys, a signature counter, and each check's text and yes/no result. Checks older than 24 hours are deleted when the next one is created.
- **Sharing:** the person who asked sees the result. Heart rate is never shared.
- **Deletion:** "Delete my identity" removes everything from the server.
- **SDK telemetry:** disabled. The SDK still contacts Presage to authenticate.
- **AI services:** none in the app.

It is not a medical device and makes no health claims.

**Limits:** it does not analyse the video in your call app, it cannot stop coercion, and I have not measured accuracy across skin tones or against deepfakes shown on a screen.
