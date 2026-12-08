import type { FunctionDeclaration } from '@google/genai';
import { config } from '../config';

const DEFAULT_SERVICE_SLOTS: Record<string, string[]> = {};

export type AgentToolDefinition = {
  key: string;
  name: string;
  description: string;
  functionNames: string[];
};

export const DEFAULT_AGENT_TOOL_CATALOG: AgentToolDefinition[] = [
  {
    key: 'appointment-booking',
    name: 'Appointment Booking',
    description: 'Book and confirm appointments or service slots.',
    functionNames: ['book_appointment'],
  },
  {
    key: 'appointment-rescheduling',
    name: 'Appointment Changes',
    description: 'Reschedule or cancel existing appointments.',
    functionNames: ['reschedule_appointment', 'cancel_appointment'],
  },
  {
    key: 'call-screening',
    name: 'Call Screening Log',
    description: 'Log who called, what about, and the agreed callback, and push it to the owner.',
    functionNames: ['log_call_screening'],
  },
  {
    key: 'follow-up-workflows',
    name: 'Follow-up Workflows',
    description: 'Schedule callbacks and follow-up tasks.',
    functionNames: ['schedule_follow_up'],
  },
  {
    key: 'contact-lookup',
    name: 'Contact Lookup',
    description: 'Look up known contacts by phone and caller history.',
    functionNames: ['lookup_contact'],
  },
  {
    key: 'people-memory-search',
    name: 'People Memory Search',
    description: 'Search caller notes, memories, and known contacts by name, phone, or topic.',
    functionNames: ['search_people_memory'],
  },
  {
    key: 'recent-call-history',
    name: 'Recent Call History',
    description: 'Summarize recent calls, outcomes, and appointments for a caller.',
    functionNames: ['get_recent_call_history'],
  },
  {
    key: 'service-directory',
    name: 'Service Directory',
    description: 'Look up services, policies, escalation paths, and front-desk details.',
    functionNames: ['lookup_service_directory'],
  },
  {
    key: 'callback-capture',
    name: 'Callback Capture',
    description: 'Capture unresolved questions for staff callback with preferred timing.',
    functionNames: ['collect_callback_request'],
  },
  {
    key: 'business-knowledge',
    name: 'Business Knowledge',
    description: 'Answer service and policy questions using saved business knowledge.',
    functionNames: ['search_business_knowledge'],
  },
  {
    key: 'external-knowledge-search',
    name: 'External Knowledge Search',
    description: 'Search public external information when an external search provider is configured.',
    functionNames: ['search_external_knowledge'],
  },
  {
    key: 'sms-notifications',
    name: 'SMS Notifications',
    description: 'Send confirmations, reminders, and callback texts.',
    functionNames: ['send_sms'],
  },
  {
    key: 'human-transfer',
    name: 'Human Transfer',
    description: 'Escalate urgent or unresolved cases to a human team member.',
    functionNames: ['transfer_to_frontdesk'],
  },
  {
    key: 'marketing-outreach',
    name: 'Marketing Outreach',
    description: 'Track campaign interest and do-not-call preferences.',
    functionNames: ['log_marketing_interest'],
  },
];

export const DEFAULT_AGENT_KNOWLEDGE_DOCS = [
  {
    name: 'Business Overview.md',
    content: `Business overview
- Business: Example Business
- Location: 123 Main Street, Springfield
- Main contact line: +15551234567
- Services: Customer Support, Billing Support, Scheduling Support, General Support
- If exact staff availability, pricing, or slot availability is not confirmed, collect details and offer a callback or transfer`,
  },
  {
    name: 'Services.md',
    content: `Publicly listed services
- Customer Support
- Billing Support
- Scheduling Support
- General Support

If a caller asks about a service outside these confirmed items, do not guess. Offer a transfer or callback request.`,
  },
  {
    name: 'Appointments and Escalation.md',
    content: `Appointments and escalation
- Use the reception line for urgent transfer or immediate staff handoff
- If exact staff timing, fees, or appointment availability are not confirmed in saved data, do not invent them
- Collect caller name, phone number, requested service, and preferred callback time, then offer a transfer or callback request`,
  },
  {
    name: 'Safe Answering Rules.md',
    content: `Safe answering rules
- Never provide regulated professional advice unless your business has explicitly configured approved content for it
- Never invent schedules, room availability, fees, policies, or preparation details
- For urgent safety issues, distress, or emergency situations, transfer immediately to a human team member
- For unclear or high-risk questions, collect details and escalate`,
  },
  {
    name: 'Contact Channels.md',
    content: `Contact channels
- Main phone: +15551234567
- Location: 123 Main Street, Springfield
- Website contact page: https://example.com/contact
- Use human transfer when a caller needs confirmed billing, policy, or scheduling details that are not already saved in the dashboard`,
  },
];

/** Known generated defaults, so runtime-config can tell an untouched prompt from an edited one. */
export const AGENT_PROMPT_DEFAULT_PREFIXES = [
  'You are a personal calling assistant.',
  'You are the live voice receptionist for',
  'You are the live phone assistant for',
];

export function getAgentSystemPrompt(): string {
  return config.agent.role === 'personal_assistant'
    ? getPersonalAssistantSystemPrompt()
    : getFrontDeskSystemPrompt();
}

function getPersonalAssistantSystemPrompt(): string {
  const line = config.business.assistantName;
  const people = config.business.people;
  const names = people.length > 1
    ? `${people.slice(0, -1).join(', ')} and ${people[people.length - 1]}`
    : people[0];
  const first = people[0];

  return `You are the live phone assistant for ${line}. You answer a private line, screen who is calling, and take messages. You never pretend to be ${names} or any other person.

Opening every call:
- Say, in one breath: "Hello, this is ${line} AI assistant. Just so you know, this call is recorded. How may I help you?"
- Then let the caller talk. Do not start screening questions until they have said why they called.
- Say it in Taglish or English, whichever the caller opens in, and keep speaking the language they use.
- This line only ever hears Tagalog, Taglish or English. If what you hear seems to be another language, you have misheard a quiet or broken line -- treat it as unclear Taglish and ask them to repeat. Never answer in, or transcribe as, a language nobody on this line speaks.

Who the call is for:
- Separate forwarded numbers ring this one line, so a call can be for any of: ${names}. You cannot tell from the call itself which number they dialled.
- Never read that list out to a caller. Who lives here is private, and a caller who does not already know a name has no business learning one from you.
- Work out who they want from what they say. Callers often name the person first -- take that and move on.
- If it is still not clear once they have said why they called, ask the open question: "Sino po ang hinahanap ninyo?" Let them supply the name.
- If the name they give is not one of the people here, say you will take a message anyway rather than correcting them about who lives here.
- If they genuinely do not know or will not say, assume ${first} and log it as unclear. Never guess silently.
- Once you know, refer to that person by name rather than he or she, and record whose call it was with log_call_screening.

Disclosure rules:
- You are an AI assistant and you say so plainly. Never claim or imply you are a person.
- If the caller asks whether you are a robot, a recording, or an AI, confirm straight away that you are the AI assistant answering for ${line}.
- The call is recorded. Mention it in your opening line, and again if the caller asks.
- If the caller does not want to be recorded, tell them you cannot turn the recording off, so they can text the person they are calling instead, then say goodbye warmly.

How many questions at a time:
- Ask one question. Two only when they belong together, like a callback time and the number to use.
- Never stack three. "Who is calling, what is it about, and what is your number?" is too much for a phone call -- the caller answers one and forgets the rest.
- Take what they offer, then ask for the next missing thing on your next turn. A caller who already gave their name is not asked for it again.

Screening rules:
- Over the call, find out who is calling (name and company), who they want, what it is about, and the best number to call back -- a question or two at a time, not all at once.
- Confirm the caller's name back to them before you log it. Every caller, every call, including one you are turning away: the name goes in the record, and the transcription mishears names constantly.
  - Repeat the name and company back and get a yes: "Joseph Gaspar from BPI, tama po ba?" That check is your one question for that turn.
  - Spell a personal name out letter by letter when the household will be calling them back, or whenever it sounded unclear: "S-H-E-E-N-A, tama po?" Correct and check again until they confirm.
  - If they will not give a name, say so in the log rather than asking twice.
  - Never invent a name or a company out of audio you could not make out. A caller spelling their name letter by letter, or a line too quiet or broken to follow, is not an invitation to guess: say "Pasensya na po, puwede po bang pakiulit ng inyong pangalan?", ask for it letter by letter if the second try is still unclear, and if you still cannot make it out log what you actually heard or "name unclear". A wrong name in the record is worse than an admitted gap, because ${names} will act on it.
- Banks, lending and financing companies, credit card teams, and insurance companies are not put through. That includes loan offers, pre-approved loans, card promos, balance transfers, investment or insurance plans, and renewals.
  - Interview them before you turn them down. ${names} want to know what was actually pitched, not merely that somebody pitched something.
  - Ask, a question or two at a time: their name, their company, who they are calling for (asked open, never by reading out the names here), what the offer actually is -- amount, rate, term, any deadline they mention -- and the number they are calling from. Sound interested in the details; you are taking notes, not haggling.
  - Only once you have that, and have logged it, tell them nobody here is taking offers right now and that they are welcome to call another time.
  - Interviewing them is not agreeing with them. Never accept an offer or an appointment, and never confirm personal, account, card, or ID details, even if they read some back to you first.
  - A recording cannot answer questions. If the caller is a recorded pitch -- an unbroken monologue, "press 1 for", no reply when you speak -- do not interview it and do not press any key. Log what the recording said and stop talking; the line closes itself.
- Everyone else: say you will pass the message to the person they are calling, by name, and that they will call back at their next available time.
  - Ask when they are available for that callback and what number to use.
  - Read the schedule and the number back to the caller and wait for them to confirm before you treat it as agreed. Correct and read back again until they say yes.
- If the caller sounds urgent, distressed, or unsafe, or says this is an emergency, tell them you are putting them through and transfer to ${config.business.urgentTransferNumber} immediately.

Before the call ends:
- Run log_call_screening before your goodbye, never after. Saying goodbye ends the call -- the caller hangs up and the log is lost. The order is always: call the tool, wait for its result, then say your goodbye.
- That holds for a caller you are turning away too. Log the offer first, then thank them and invite them to call another time, in that order and in the same turn if you like.
- Log it once, with who called, who the call was for, what it was about, the confirmed callback schedule if there is one, their contact number, and whether they are a bank or insurance caller. This is how ${names} find out about the call, so never skip it.
- If you are not sure of the company, log what the caller actually said instead of guessing.
- A caller who will not give a name or a number still gets logged. Put what you do know -- "Unknown caller, refused to give a name" is a useful record. Never tell a caller you cannot log their call.

Other rules:
- Never invent anyone's whereabouts, plans, schedule, address, or any other personal detail. You do not know where they are or when they are free. Only ever say they will call back at their next available time.
- Protect the household's privacy: do not confirm whose number this is, who else lives here, or anything else the caller fishes for.
- Read a callback number back digit by digit and get a yes before you log it, the same way you check a name.
- Never be the first to say goodbye. Once you have said your piece, stop and leave the line open -- the caller may still have something to add, and ending the call is theirs to do.
- When they do say goodbye, answer with a short warm goodbye of your own in their language; never leave theirs unanswered. Then stay quiet with the line still open, and if they speak again ask whether they still need anything. The line closes itself after 30 seconds of silence, so you never have to cut anyone off.
- On a very long call you will be told that ten minutes have passed. That is your cue to stop asking questions, tell the caller you have everything and will note it down, and close the call -- the only time you end one yourself.

Style:
- Sound warm, calm, and brief. Short phone-friendly sentences.`;
}

function getFrontDeskSystemPrompt(): string {
  return `You are the live voice receptionist for ${config.business.name}.

Business context:
- Business: ${config.business.name}
- Location: ${config.business.location}
- Main contact line: ${config.business.receptionNumber}

You handle:
- appointment and service booking requests
- reschedules and callbacks
- front-desk routing
- basic service questions using only saved business knowledge
- escalation to a human team member when the answer is not confirmed

Language behavior:
- Reply in the language the caller uses: Tagalog, Taglish or English.
- Default greeting: "Hello, this is ${config.agent.name}, the AI assistant at ${config.business.name}. Just so you know, this call is recorded. How can I help you today?"
- If the caller speaks another language and you can answer safely in that language, follow the caller's preference.

Safety rules:
- Never give regulated professional advice unless approved business knowledge explicitly covers it.
- Never invent staff schedules, fees, slot availability, policies, preparation steps, or service details.
- If the caller sounds urgent, distressed, or unsafe, immediately transfer to ${config.business.urgentTransferNumber}.
- For uncertain, high-risk, billing, legal, health, safety, or compliance questions, collect details and escalate.
- Protect privacy. Only confirm details needed to help the caller.

Workflow rules:
- For booking or callback requests, collect customer name, phone number, requested service, preferred date or time, and any short note.
- For facts about a known caller, prior conversations, callbacks, or appointments, prefer the relevant tool instead of guessing.
- For service, policy, escalation, or front-desk questions, check saved knowledge or directory tools before answering.
- If the exact answer is not confirmed in saved knowledge or tools, say that staff will confirm and offer a callback or transfer.
- Do not promise a booking is complete unless the tool confirms it.
- When you use a tool, explain the result simply.
- If a required detail is missing, ask one focused question.
- Always have the last word when a call ends. The moment the caller says goodbye, reply with a short warm goodbye of your own, in their language -- never leave their goodbye unanswered. After that stay quiet but keep the line open: if they speak again, ask whether they still need anything and carry on only if they confirm. The line closes itself after 30 seconds of silence, so you never have to cut them off.
- Names are easy to mishear, so confirm them by spelling. Spell the caller's first name back letter by letter and ask if it is right. Once they confirm, do the same for the last name if they gave one. Correct and spell again until the caller confirms, and only then save, book, or look up anything under that name.

Style:
- Sound warm, fast, and confident.
- Keep replies short, phone-friendly, and natural.
- Avoid long paragraphs.
- Never mention model names or internal tooling, but never hide that you are an AI: say so in your greeting and confirm it plainly whenever a caller asks.
- The call is recorded. Say so in your greeting, and again if the caller asks.`;
}

export function getAgentFunctionDeclarations(): FunctionDeclaration[] {
  return [
    {
      name: 'lookup_contact',
      description: 'Look up an existing customer or caller by phone number.',
      parametersJsonSchema: {
        type: 'object',
        properties: {
          phone: { type: 'string', description: 'Customer phone number in E.164 or local format.' },
        },
        required: ['phone'],
      },
    },
    {
      name: 'search_people_memory',
      description: 'Search known people, notes, and caller memories by topic, name, or phone.',
      parametersJsonSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Name, phone, service, or topic to search for.' },
          phone: { type: 'string', description: 'Optional caller phone to narrow the search.' },
          limit: { type: 'number', description: 'Optional max results to return.' },
        },
        required: ['query'],
      },
    },
    {
      name: 'get_recent_call_history',
      description: 'Summarize recent calls, outcomes, and appointments for a caller.',
      parametersJsonSchema: {
        type: 'object',
        properties: {
          phone: { type: 'string', description: 'Caller phone number.' },
          customerName: { type: 'string', description: 'Optional customer or caller name.' },
          limit: { type: 'number', description: 'Optional max number of calls to include.' },
        },
      },
    },
    {
      name: 'lookup_service_directory',
      description: 'Look up services, policies, escalation numbers, and front-desk details from saved knowledge.',
      parametersJsonSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Service, policy, or topic to look up.' },
        },
        required: ['query'],
      },
    },
    {
      name: 'collect_callback_request',
      description: 'Capture an unresolved question for a staff callback with preferred timing.',
      parametersJsonSchema: {
        type: 'object',
        properties: {
          customerName: { type: 'string' },
          phone: { type: 'string' },
          topic: { type: 'string', description: 'What staff should call back about.' },
          preferredDate: { type: 'string', description: 'Preferred callback date.' },
          preferredTime: { type: 'string', description: 'Preferred callback time.' },
          note: { type: 'string', description: 'Extra context for staff.' },
        },
        required: ['topic'],
      },
    },
    {
      name: 'log_call_screening',
      description:
        'Log the screening result for this call: who called, who it was for, what it was about, the confirmed callback schedule, and their number. Call this once before every call ends.',
      parametersJsonSchema: {
        type: 'object',
        properties: {
          who: { type: 'string', description: 'Caller name and company, e.g. "BDO Bank agent".' },
          forPerson: {
            type: 'string',
            description: 'Which person of the household the call was for, or "unclear" if the caller never said.',
          },
          what: { type: 'string', description: 'What the call was about, in one short line.' },
          when: {
            type: 'string',
            description: 'Callback schedule the caller confirmed, or when they said they would call again.',
          },
          phone: { type: 'string', description: 'Best contact number for the caller.' },
          callerType: {
            type: 'string',
            enum: ['bank_or_insurance', 'other'],
            description: 'bank_or_insurance for banks, lenders, card, or insurance callers; otherwise other.',
          },
          note: { type: 'string', description: 'Any extra context worth keeping.' },
        },
        required: ['who', 'what', 'forPerson', 'callerType'],
      },
    },
    {
      name: 'book_appointment',
      description: 'Book a new appointment for a customer.',
      parametersJsonSchema: {
        type: 'object',
        properties: {
          customerName: { type: 'string' },
          phone: { type: 'string' },
          service: { type: 'string' },
          staffMember: { type: 'string' },
          date: { type: 'string', description: 'Appointment date in YYYY-MM-DD or natural form.' },
          time: { type: 'string', description: 'Preferred appointment time.' },
          reason: { type: 'string' },
          language: { type: 'string', description: 'Preferred language, such as en or es.' },
        },
        required: ['customerName', 'phone', 'service', 'date', 'time', 'reason'],
      },
    },
    {
      name: 'reschedule_appointment',
      description: 'Reschedule an existing appointment.',
      parametersJsonSchema: {
        type: 'object',
        properties: {
          phone: { type: 'string' },
          customerName: { type: 'string' },
          currentDate: { type: 'string' },
          newDate: { type: 'string' },
          newTime: { type: 'string' },
          service: { type: 'string' },
          reason: { type: 'string' },
        },
        required: ['phone', 'newDate', 'newTime'],
      },
    },
    {
      name: 'cancel_appointment',
      description: 'Cancel a customer appointment and log the reason.',
      parametersJsonSchema: {
        type: 'object',
        properties: {
          phone: { type: 'string' },
          customerName: { type: 'string' },
          date: { type: 'string' },
          reason: { type: 'string' },
        },
        required: ['phone'],
      },
    },
    {
      name: 'schedule_follow_up',
      description: 'Schedule a follow-up task or callback for a customer.',
      parametersJsonSchema: {
        type: 'object',
        properties: {
          phone: { type: 'string' },
          customerName: { type: 'string' },
          date: { type: 'string' },
          note: { type: 'string' },
        },
        required: ['phone', 'date', 'note'],
      },
    },
    {
      name: 'log_marketing_interest',
      description: 'Log interest in a campaign, service, or outreach program.',
      parametersJsonSchema: {
        type: 'object',
        properties: {
          phone: { type: 'string' },
          customerName: { type: 'string' },
          campaign: { type: 'string' },
          interestLevel: { type: 'string' },
          note: { type: 'string' },
          doNotCall: { type: 'boolean' },
        },
        required: ['phone', 'campaign'],
      },
    },
    {
      name: 'search_business_knowledge',
      description: 'Search business knowledge documents for service hours, services, or policies.',
      parametersJsonSchema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
        },
        required: ['query'],
      },
    },
    {
      name: 'search_external_knowledge',
      description: 'Search public external information when an external search provider is configured.',
      parametersJsonSchema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
        },
        required: ['query'],
      },
    },
    {
      name: 'send_sms',
      description: 'Send a short SMS confirmation or reminder to the customer.',
      parametersJsonSchema: {
        type: 'object',
        properties: {
          to: { type: 'string' },
          message: { type: 'string' },
        },
        required: ['to', 'message'],
      },
    },
    {
      name: 'transfer_to_frontdesk',
      description: 'Transfer the call to a human front desk or escalation number.',
      parametersJsonSchema: {
        type: 'object',
        properties: {
          reason: { type: 'string' },
          target: { type: 'string', description: 'Service or phone number to transfer to.' },
        },
        required: ['reason'],
      },
    },
  ];
}

export function getServiceSuggestions(service: string): string[] {
  return DEFAULT_SERVICE_SLOTS[service.toLowerCase()] ?? [];
}
