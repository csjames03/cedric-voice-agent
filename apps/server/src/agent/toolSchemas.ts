import { Type, type FunctionDeclaration } from '@google/genai';
import type { ToolName } from './stateMachine.js';

/**
 * Gemini function declarations. Uses `parameters` (OpenAPI-style Schema), which both generateContent and the
 * Live API accept. Descriptions are short on purpose: they cost tokens on every turn.
 */
export const TOOL_DECLARATIONS: (FunctionDeclaration & { name: ToolName })[] = [
  {
    name: 'get_screen_state',
    description:
      'What the CRM screen shows right now (view, form values, validation errors) plus the task state.',
  },
  {
    name: 'open_create_contact',
    description: 'Open the Contacts list and click "Create Contact" to show an empty contact form.',
  },
  {
    name: 'open_contact_for_edit',
    description:
      'Open a SAVED contact and click Edit, to change it. With no arguments: the contact saved or edited last in ' +
      'this session. With name: searches contacts; returns candidates if several match (ask which, then pass id).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, description: 'Name to search for' },
        id: { type: Type.STRING, description: 'Exact contact id (from candidates)' },
      },
    },
  },
  {
    name: 'set_fields',
    description:
      'Type values into the open contact form (new or being edited). Pass only the fields to change. Returns what ' +
      'the screen shows for each field afterwards. Pass an empty string to clear a field. Title needs an account.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        salutation: { type: Type.STRING, description: 'One of: Mr., Ms., Mrs., Dr.' },
        firstName: { type: Type.STRING },
        lastName: { type: Type.STRING },
        email: { type: Type.STRING },
        phone: { type: Type.STRING },
        title: {
          type: Type.STRING,
          description: "Job title. In EspoCRM it is the contact's title at the account.",
        },
        addressStreet: { type: Type.STRING },
        addressCity: { type: Type.STRING },
        addressState: { type: Type.STRING, description: 'State or province' },
        addressPostalCode: { type: Type.STRING },
        addressCountry: { type: Type.STRING },
        birthday: { type: Type.STRING, description: 'YYYY-MM-DD' },
        description: { type: Type.STRING, description: 'Free-text notes about the contact' },
      },
    },
  },
  {
    name: 'set_account',
    description:
      'Link the contact to an existing account (company) by name. Returns selected, or a list of candidates if the ' +
      'name is not an exact match (ask the user which one), or not_found.',
    parameters: {
      type: Type.OBJECT,
      properties: { name: { type: Type.STRING, description: 'Account name, exactly as the user said it' } },
      required: ['name'],
    },
  },
  {
    name: 'find_opportunity',
    description:
      'Search opportunities (deals) by name or account name. Returns matches with id, name, account, stage, amount. ' +
      'If several match, ask the user which one.',
    parameters: {
      type: Type.OBJECT,
      properties: { query: { type: Type.STRING, description: 'Words from the deal name or its account' } },
      required: ['query'],
    },
  },
  {
    name: 'open_opportunity',
    description:
      'Open an opportunity by id (from find_opportunity) and click Edit. Returns its current stage and the allowed stages.',
    parameters: {
      type: Type.OBJECT,
      properties: { id: { type: Type.STRING } },
      required: ['id'],
    },
  },
  {
    name: 'set_stage',
    description: 'Set the stage on the open opportunity. Probability updates automatically.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        stage: {
          type: Type.STRING,
          enum: ['Prospecting', 'Qualification', 'Proposal', 'Negotiation', 'Closed Won', 'Closed Lost'],
        },
      },
      required: ['stage'],
    },
  },
  {
    name: 'read_form',
    description: 'Read every value currently in the open form, plus any validation errors.',
  },
  {
    name: 'request_confirmation',
    description:
      'Call when the values are ready. Reads the form and returns what to read back to the user (for edits and ' +
      'opportunities: what changed). After this, wait for the user to say yes before save_record.',
  },
  {
    name: 'save_record',
    description: 'Click Save. Only after request_confirmation AND an explicit yes from the user.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        user_confirmed: {
          type: Type.BOOLEAN,
          description: 'true only if the user explicitly said yes to the values you read back',
        },
      },
      required: ['user_confirmed'],
    },
  },
  {
    name: 'verify_record',
    description:
      'After a save: check the saved record on screen and through the CRM API. Required before saying it is saved.',
    parameters: {
      type: Type.OBJECT,
      properties: { id: { type: Type.STRING, description: 'Record id (optional)' } },
    },
  },
  {
    name: 'cancel_task',
    description:
      'Abandon the current task without saving and close the form (a saved record stays as it was).',
  },
  {
    name: 'get_action_log',
    description:
      'The list of actions taken so far in this session, with results. Use it to answer "what did you do?".',
    parameters: {
      type: Type.OBJECT,
      properties: { last: { type: Type.INTEGER, description: 'How many recent actions (default 20)' } },
    },
  },
  {
    name: 'point_to',
    description: 'Highlight a control on screen WITHOUT clicking it, to show the user where it is.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        target: {
          type: Type.STRING,
          enum: [
            'create_button',
            'save_button',
            'cancel_button',
            'edit_button',
            'salutation',
            'firstName',
            'lastName',
            'email',
            'phone',
            'account',
            'address',
            'birthday',
            'description',
            'stage',
          ],
        },
      },
      required: ['target'],
    },
  },
];
