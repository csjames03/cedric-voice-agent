/**
 * Every EspoCRM selector lives here and nowhere else.
 * Checked on the live demo on 2026-11-27 (see docs/recon.md).
 */

export const ROUTES = {
  contactList: '#Contact',
  contactCreate: '#Contact/create',
  contactView: (id: string) => `#Contact/view/${id}`,
  opportunityView: (id: string) => `#Opportunity/view/${id}`,
} as const;

/** Matches the saved-record hash and captures the id. */
export const CONTACT_VIEW_RE = /#Contact\/view\/([a-zA-Z0-9]+)/;
export const OPPORTUNITY_VIEW_RE = /#Opportunity\/view\/([a-zA-Z0-9]+)/;

export const LOGIN = {
  form: '#login-form',
  username: '#field-userName',
  password: '#field-password', // hidden input on the demo, value "1"
  submit: '#btn-login',
} as const;

/** "Create Contact" link on the list view (an <a href="#Contact/create">). */
export const LIST_CREATE_BUTTON = '.page-header a[data-action="create"]';

/** Present once the app shell has loaded after login. */
// #navbar itself is 0 px tall on the real demo (its child is the visible sidebar), so wait for the child.
export const APP_SHELL = '#navbar > .navbar';

const cell = (name: string) => `.record .cell[data-name="${name}"]`;

export const CONTACT_FORM = {
  cell,
  salutation: 'select[data-name="salutationName"]', // selectize widget
  firstName: 'input[data-name="firstName"]',
  lastName: 'input[data-name="lastName"]',
  email: `${cell('emailAddress')} input.email-address`,
  phone: `${cell('phoneNumber')} input.phone-number`,
  addressStreet: 'textarea[data-name="addressStreet"]',
  addressCity: 'input[data-name="addressCity"]',
  addressState: 'input[data-name="addressState"]',
  addressPostalCode: 'input[data-name="addressPostalCode"]',
  addressCountry: 'input[data-name="addressCountry"]',
  /** Datepicker input: typed in the app's date format (Settings.dateFormat, MM/DD/YYYY on the demo). */
  birthday: 'input[data-name="birthday"]',
  description: 'textarea[data-name="description"]',
  accountsInput: `${cell('accounts')} input.main-element`,
  // Direct children only: the remove link, title input and menu items inside each row ALSO carry data-id.
  accountsSelected: `${cell('accounts')} .link-container > .list-group-item[data-id]`,
  accountItem: (accountId: string) =>
    `${cell('accounts')} .link-container > .list-group-item[data-id="${accountId}"]`,
  accountItemName: '.link-item-name',
  accountClear: `${cell('accounts')} a[data-action="clearLink"]`,
  accountTitle: (accountId: string) =>
    `${cell('accounts')} .link-container > .list-group-item[data-id="${accountId}"] input.role`,
  autocompleteVisible: '.autocomplete-suggestions:visible',
  autocompleteItem: '.autocomplete-suggestions:visible .autocomplete-suggestion',
  saveButton: 'button[data-action="save"]',
  cancelButton: 'button[data-action="cancel"]',
} as const;

export const ERRORS = {
  errorCell: '.record .cell.has-error',
  popover: '.popover',
  dangerAlert: '.alert.alert-danger',
} as const;

export const RECORD_VIEW = {
  cell,
  fieldValue: (name: string) => `${cell(name)} .field`,
  /** Puts a saved record into edit mode (the URL doesn't change). */
  editButton: '.actions-btn-group button[data-action="edit"]',
  /** In edit mode. After a successful save the inputs disappear and the Edit button is back. */
  saveButton: '.record button[data-action="save"]',
  cancelEditButton: '.record button[data-action="cancelEdit"]',
  /** Espo's "can't be handled" page, e.g. a record removed by the demo reset. */
  notFound: 'text=/url you requested can.t be handled/i',
} as const;

export const OPPORTUNITY_FORM = {
  /** Selectize widget; probability follows the stage automatically. */
  stage: 'select[data-name="stage"]',
  stageVisible: `${cell('stage')} .selectize-control`,
  name: 'input[data-name="name"]',
  accountName: `${cell('account')} input.main-element`,
} as const;

/** Espo's confirm modal. Cancel on a dirty create form does NOT show one on the demo; kept as a safety net. */
export const MODAL = {
  dialog: '.modal-dialog:visible',
  confirmButton: '.modal-dialog:visible button[data-name="confirm"]',
} as const;

/** Targets the agent may point at (point_to tool). */
export const POINTABLE: Record<string, string> = {
  create_button: LIST_CREATE_BUTTON,
  save_button: CONTACT_FORM.saveButton,
  cancel_button: CONTACT_FORM.cancelButton,
  salutation: `${cell('name')} .selectize-control`,
  firstName: CONTACT_FORM.firstName,
  lastName: CONTACT_FORM.lastName,
  email: CONTACT_FORM.email,
  phone: CONTACT_FORM.phone,
  account: CONTACT_FORM.accountsInput,
  address: CONTACT_FORM.addressStreet,
  birthday: CONTACT_FORM.birthday,
  description: CONTACT_FORM.description,
  edit_button: '.actions-btn-group button[data-action="edit"]',
  stage: `${cell('stage')} .selectize-control, ${cell('stage')} .field`,
};
