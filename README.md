# RealBeat Countersign

Someone on a call asks you to move money. Is it really them? Ask for a **countersign**: they answer on their own enrolled iPhone with a live pulse, two gestures on cue and Face ID, and your browser shows whether to trust the request.

Built with the [Presage SmartSpectra SDK](https://github.com/Presage-Security/SmartSpectra) for iOS.

## How it works

1. **Enroll once.** The iPhone creates a Secure Enclave key that only signs after Face ID. App Attest certifies the genuine app and device, and binds that key to them.
2. **Pair once.** They send you their contact code through a channel you already trust. In person is safest, but not required.
3. **Ask.** On the web page you pick the contact and write what they are asking for. You get a link and QR code.
4. **Answer.** Their phone shows that exact text. SmartSpectra finds a steady pulse, the person must smile and blink three times, in a random order and at random moments, and the pulse must still be there afterwards.
5. **Sign.** Face ID unlocks the key, which signs the request. The page turns green or red.

| Layer | What it proves |
| --- | --- |
| Pairing + Face ID key | It is the person you enrolled, not just any human |
| App Attest | The answer comes from the unmodified app on a real iPhone |
| SmartSpectra pulse + gestures on cue | Someone is live in front of the camera now, not a recording that ignores the prompt |
| Signed purpose, nonce, counter | The answer is for this request and cannot be replayed |

## What it does not do

- It does not analyse the video you see in Zoom, Meet or another app. It confirms the person through a second channel.
- It does not stop coercion, or a contact code that was accepted from the scammer in the first place.
- Face ID runs right after the pulse check, not during it, so the two are not proven to be the same face.
- A jailbroken iPhone could feed fake camera frames. App Attest does not guarantee detection of that.
- SmartSpectra validates pulse between 40 and 110 bpm. People outside that range need another way to confirm.
- It has not been evaluated for accuracy across skin tones, lighting or deepfakes shown on a screen.
- It is not a medical device.

## Consent and data

- The camera runs only during a check the person accepts, after explicit consent at enrollment.
- Video, pulse and expressions are processed on the iPhone and discarded when the check ends. They are never sent to our server.
- The server stores the name, two public keys, a signature counter, and each check's text and yes/no result. Checks older than 24 hours are deleted when the next one is created.
- SmartSpectra telemetry is disabled (`enableTelemetry = false`). The SDK still contacts Presage to authenticate.
- "Delete my identity" in the app removes everything from the server.

## Setup

You need a Mac with Xcode, an iPhone with Face ID and iOS 17 or later, an Apple Developer team that can use App Attest, a free Cloudflare account and a [SmartSpectra API key](https://physiology.presagetech.com).

### 1. Backend

```sh
cd backend
npm install
npx wrangler login
npx wrangler d1 create realbeat-countersign   # copy database_id into wrangler.jsonc
npm run db:remote
npm run deploy
npx wrangler secret put APPLE_APP_ID          # <Team ID>.<bundle identifier>, same as in the app
```

### 2. iPhone app

```sh
cd ios
cp Config/Local.example.xcconfig Config/Local.xcconfig   # fill in the four values
open RealBeat.xcodeproj
```

Select your iPhone and press Run. The simulator has no camera and no App Attest.

### Tests

```sh
cd backend && npm test && npm run test:e2e   # Apple's official sample, then the full protocol and attacks
cd ios && swift test                          # liveness rules
```

## Code map

- `ios/RealBeat/Services/VitalsSession.swift`: SmartSpectra integration
- `ios/RealBeat/Core/LivenessEngine.swift`: rules that turn live signals into a decision
- `ios/RealBeat/Services/IdentityKey.swift`, `EnrollmentStore.swift`: Face ID key and App Attest
- `backend/src/attest.ts`: server-side App Attest validation
- `backend/src/app.ts`: enrollment and checks
- `backend/public/`: the page for the person asking

The API key is compiled into the app, which is fine for a demo. Use SmartSpectra's OAuth setup before distributing it.
