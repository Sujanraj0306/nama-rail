# Status and next steps (18 Dec)

## Where things stand
- Code: github.com/Sujanraj0306/nama-rail. CI runs on every push: 20 tests, 14 journey scenarios, build. All green.
- AWS: the account (project "New Project", 379454270135) is **blocked by AWS**: "This account is currently blocked and not recognized as a valid account." Every deploy (Lambda, EC2, Amplify) is refused. Only AWS Support can lift this.
- Meanwhile the app runs on **simulated AWS** (LocalStack or moto) with the same code. Moving to real AWS is a configuration change, not a rewrite.

## 1. Unblock AWS (you, ~5 min)
Sign in as sujanraj06032005@gmail.com → Settings → Billing → **Contact support** (or the link in the error):
support.console.aws.amazon.com → Create case → Account and billing → Account → "Account is blocked".
Paste:
> My account 379454270135 ("New Project") is blocked: "This account is currently blocked and not recognized as a valid account." Billing shows "Actions are currently unavailable. To protect your account, some actions have been disabled." I'm a student building a project for the AWS Builder Center Winter Hacks hackathon (deadline 20 Dec 2026, midnight IST). Please tell me what verification you need to restore access. Chat or phone is welcome.
Also check the email inbox (and spam) and the Health dashboard for a verification request.

## 2. Run the app on your laptop today (simulated AWS)
Either:
- **Docker or Finch** (LocalStack, recommended for the video): `docker compose up --build` → http://localhost:3001
- **No Docker** (moto): `npm ci && bash scripts/local-sim.sh` → http://localhost:3001
Then tap "Try a demo trip". Set `ANTHROPIC_API_KEY` and `LLM_PROVIDER=anthropic` in your shell for the AI summary.

## 3. When AWS is unblocked (Claude does this)
Add an empty file `DEPLOY_AWS` to the repo root and push. CI then deploys to ap-southeast-2:
EC2 + DynamoDB + CloudFront (`template-ec2.yaml`). If Lambda is allowed by then, the serverless version (`template.yaml`) is ready too.
After deploy: WhatsApp webhook = `<app url>/api/whatsapp`, verify token `nama-rail-verify`.

## 4. Optional, any time
- GitHub secret `RAPIDAPI_KEY` (free Indian Railways API on rapidapi.com) for real PNRs.
- GitHub secret `WA_TOKEN` (Meta system-user token) for WhatsApp.
