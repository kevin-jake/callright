// Live probe: runs the real oFono CallControl against the attached phone.
// Usage: PHONE_CALL_CONTROL=ofono npx tsx src/services/phone/ofono-live-check.ts [answer|hangup]
import { defaultCallControl } from './call-control';

async function main(): Promise<void> {
  const action = process.argv[2];
  const control = defaultCallControl;

  const state = await control.pollState();
  console.log(`backend=${control.name} state=${state.state} number=${state.number || '(none)'}`);

  if (action === 'answer') {
    await control.answer();
    console.log('answered');
  } else if (action === 'hangup') {
    await control.hangup();
    console.log('hung up');
  }
}

void main().catch((error) => {
  console.error('failed:', error instanceof Error ? error.message : error);
  process.exit(1);
});
