// Plain TypeScript: where a person stands in onboarding, shared by the HR Onboarding page's tabs, labels and badges.
import type { Profile } from '../hrData';

export type OnboardingTab = 'all' | 'pending' | 'rejected' | 'approved';
type Subject = Pick<Profile, 'onboardingCompleted' | 'approvalStatus'>;

// The label shown on a row. "Approved" also covers anyone who finished onboarding before approvals existed.
export function onboardingStatus(e: Subject): { label: string; variant: 'warning' | 'danger' | 'success' } {
  if (e.approvalStatus === 'pending') return { label: 'Pending Approval', variant: 'warning' };
  if (e.approvalStatus === 'rejected') return { label: 'Rejected', variant: 'danger' };
  if (e.approvalStatus === 'approved' || e.onboardingCompleted) return { label: 'Approved', variant: 'success' };
  return { label: 'Invite Sent', variant: 'warning' };
}

// Which tab a person is listed under.
export function matchesOnboardingTab(e: Subject, tab: OnboardingTab): boolean {
  if (tab === 'pending') return !!e.onboardingCompleted && e.approvalStatus === 'pending';
  if (tab === 'rejected') return e.approvalStatus === 'rejected';
  if (tab === 'approved') return e.approvalStatus === 'approved' || (!e.approvalStatus && !!e.onboardingCompleted);
  return true;
}

// Documents can be reviewed once the person has submitted (or been rejected) or has completed onboarding.
export const canReviewDocuments = (e: Subject): boolean => e.approvalStatus === 'pending' || e.approvalStatus === 'rejected' || !!e.onboardingCompleted;

// ── What HR asks to have sent again ─────────────────────────────────────────────────────────────────────────────

/** The parts of a submission HR can send back, with the fields that count as sending each one again. */
export const CHANGE_ITEMS = {
  bank: { label: 'Bank details', fields: ['bankName', 'accountNumber'] },
  picture: { label: 'Profile picture', fields: ['profilePicture'] },
  cv: { label: 'CV', fields: ['cvFileData'] },
  identity: { label: 'Identity document', fields: ['identityDocs'] },
  passport: { label: 'Passport', fields: ['passportFileData'] },
} as const;
export type ChangeItem = keyof typeof CHANGE_ITEMS;
export interface ChangeRequest { item: ChangeItem; reason: string }

/** Only well-formed requests: a known item, once, with a reason. Anything else is dropped. */
export function cleanChangeRequests(raw: unknown): ChangeRequest[] {
  if (!Array.isArray(raw)) return [];
  const byItem = new Map<ChangeItem, ChangeRequest>();
  for (const r of raw as { item?: unknown; reason?: unknown }[]) {
    if (typeof r?.item !== 'string' || !Object.hasOwn(CHANGE_ITEMS, r.item) || typeof r.reason !== 'string') continue;
    const reason = r.reason.trim().slice(0, 500);
    if (reason) byItem.set(r.item as ChangeItem, { item: r.item as ChangeItem, reason });
  }
  return [...byItem.values()];
}

/** The names of the requested items that this submission does not send again. */
export function missingResubmissions(requests: ChangeRequest[], sent: Record<string, unknown>, region?: Profile['region']): string[] {
  const text = (v: unknown) => typeof v === 'string' && v.trim() !== '';
  // Identity is a list of scans, and every scan the region needs must be there. The rest are single pieces of text.
  const given = (field: string, v: unknown) => (field === 'identityDocs'
    ? Array.isArray(v) && v.length >= identityScansNeeded(region) && v.every(d => text((d as { data?: unknown } | null)?.data))
    : text(v));
  // The routing number or IBAN goes with the bank details, except for a wallet, which has none.
  const bankIdMissing = () => (isUsa(region) || !isMobileWallet(String(sent.bankName ?? ''))) && !text(sent.iban);
  return requests
    .filter(r => !CHANGE_ITEMS[r.item].fields.every(f => given(f, sent[f])) || (r.item === 'bank' && bankIdMissing()))
    .map(r => CHANGE_ITEMS[r.item].label);
}

/** One line for a notification: "CV: the last page is missing; Bank details: wrong IBAN". */
export const describeChanges = (requests: ChangeRequest[], note: string): string =>
  [...requests.map(r => `${CHANGE_ITEMS[r.item].label}: ${r.reason}`), note.trim()].filter(Boolean).join('; ');

// ── The employee's own onboarding wizard ────────────────────────────────────────────────────────────────────────
// Plain rules for what the wizard asks for and accepts, kept out of the screens so they can be tested.

type Region = Profile['region'];
const isUsa = (region: Region): boolean => region === 'USA';

export const ONBOARDING_STEPS = ['Bank details', 'Documents', 'Guide', 'Sign off'] as const;

/** What the bank's second number is called: a routing number in the USA, an IBAN elsewhere. */
export const bankIdLabel = (region: Region): string => (isUsa(region) ? 'Routing Number' : 'IBAN');
/** How many identity scans are needed: one licence or permit in the USA, both sides of a CNIC elsewhere. */
export const identityScansNeeded = (region: Region): number => (isUsa(region) ? 1 : 2);
/** The documents step is split into pages: photo and CV, identity, and (USA only) an optional passport. */
export const documentPages = (region: Region): number => (isUsa(region) ? 3 : 2);

/** All of one person's documents are stored together in a single row whose JSON field holds 8,000,000 bytes, so the files
 *  added in the wizard share this much (the base64 text of the CV, the identity scans and the passport together). */
export const DOCS_BUDGET_BYTES = 7_900_000;
/** About how many MB of files fit in the budget (base64 text is about a third bigger than the file). */
export const DOCS_BUDGET_MB = Math.round(DOCS_BUDGET_BYTES / 1.37 / 1048576);
/** The size, in the same units as the budget, of a person's whole stored documents record (what the database measures). */
export const storedDocsBytes = (docs: object | null | undefined): number => (docs ? JSON.stringify(docs).length : 0);
/** How much of the budget each stored document takes, so a replacement can be sized against the ones being kept. */
export function docSizesByItem(docs: Record<string, unknown> | null | undefined): { cv: number; identity: number; passport: number } {
  const size = (...keys: string[]) => keys.reduce((sum, key) => sum + (docs?.[key] ? JSON.stringify(docs[key]).length : 0), 0);
  return { cv: size('cvFileName', 'cvFileData'), identity: size('identityDocs'), passport: size('passportFileName', 'passportFileData') };
}
/** The size of some base64 documents added together. */
export const docsBytes = (...parts: (string | null | undefined)[]): number => parts.reduce((sum, p) => sum + (p ? p.length : 0), 0);
/** The message for a file that does not fit what is left of the budget. */
export function overBudgetMessage(leftBytes: number): string {
  const kb = Math.max(0, Math.floor(leftBytes / 1.37 / 1024)); // base64 is about a third bigger than the file
  return `That file is too large: all your documents together can be about ${DOCS_BUDGET_MB} MB, and about ${kb} KB of that is left. Please use a smaller file or a lower-resolution scan.`;
}

const digitsOnly = (s: string) => s.replace(/[\s-]/g, '');

/** Mobile wallets (JazzCash, Easypaisa and the like) pay to a phone-style account number and have no IBAN. */
export const isMobileWallet = (bankName: string): boolean => /jazz\s*cash|easy\s*paisa|sada\s*pay|naya\s*pay|upaisa|wallet/i.test(bankName);

export type BankDetails = { bankName: string; accountNumber: string; iban: string };

/** An error message for the bank details, or '' when they are fine. A wallet (outside the USA) needs no IBAN. */
export function validateBankDetails(bank: BankDetails, region: Region): string {
  const label = bankIdLabel(region);
  const wallet = !isUsa(region) && isMobileWallet(bank.bankName);
  if (!bank.bankName.trim() || !bank.accountNumber.trim() || (!wallet && !bank.iban.trim())) {
    return `Required: all bank details (Bank Name, Account Number, and ${label}) must be filled to proceed.${isUsa(region) ? '' : ' For a wallet such as JazzCash or Easypaisa, name it as the bank and leave the IBAN empty.'}`;
  }
  if (wallet && !/^(\+?92|0)3\d{9}$/.test(digitsOnly(bank.accountNumber))) return 'A wallet account number is the mobile number registered with it, for example 03001234567.';
  if (!wallet && !/^[0-9A-Za-z\- ]{6,34}$/.test(bank.accountNumber.trim())) return 'The account number should be 6 to 34 letters or digits.';
  if (isUsa(region) && !/^\d{9}$/.test(digitsOnly(bank.iban))) return 'A routing number is exactly 9 digits.';
  if (!isUsa(region) && bank.iban.trim() && !/^[A-Za-z]{2}\d{2}[A-Za-z0-9]{10,30}$/.test(digitsOnly(bank.iban))) return 'That IBAN does not look right: it starts with two letters and two digits, for example PK36SCBL0000001123456702.';
  return '';
}

/** An error message when the typed signature is not the person's full name (case and extra spaces do not matter). */
export function validateSignature(signed: string, fullName: string): string {
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  return signed.trim() && norm(signed) === norm(fullName) ? '' : 'Please sign with your exact full name to confirm.';
}

/** True for a PDF (by type, or by name when the browser gives no type). */
export const isPdf = (file: Pick<File, 'type' | 'name'>): boolean => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);

/** What the guide step tells a new employee about. Kept next to the app's real sections. */
export const FEATURE_GUIDE = [
  { title: 'My Dashboard', text: 'Check your paid time off (PTO) and sick-leave balances, and see when each month’s salary is due.' },
  { title: 'Leave Management', text: 'Request leave by choosing dates and a reason, and follow the decision as HR or Admin makes it.' },
  { title: 'Salary', text: 'Open your payslips: base pay, bonuses and any leave deductions, month by month.' },
  { title: 'Tickets', text: 'Raise a question or problem with HR or Technical Support and keep the whole conversation in one place.' },
  { title: 'Team Chat', text: 'Message your team and HR, share files and see announcements from one place.' },
] as const;
