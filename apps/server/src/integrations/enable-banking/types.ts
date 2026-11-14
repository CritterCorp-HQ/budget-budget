/**
 * Subset of the Enable Banking API we use. Field names mirror the API.
 * Reference: https://enablebanking.com/docs/api/reference/
 */

export interface Aspsp {
  name: string;
  country: string;
  logo?: string;
  maximum_consent_validity?: number;
  psu_types?: string[];
}

export interface StartAuthorizationRequest {
  access: { valid_until: string };
  aspsp: { name: string; country: string };
  /** Opaque value echoed back on the redirect; we use it to find the connection and as CSRF token. */
  state: string;
  redirect_url: string;
  psu_type: "personal" | "business";
  language?: string;
}

export interface StartAuthorizationResponse {
  url: string;
  authorization_id: string;
}

export interface SessionAccount {
  uid: string;
  account_id?: { iban?: string; other?: { identification: string; scheme_name: string } };
  name?: string;
  currency?: string;
  cash_account_type?: string;
  product?: string;
}

export interface CreateSessionResponse {
  session_id: string;
  accounts: SessionAccount[];
  aspsp: { name: string; country: string };
  psu_type: string;
  access: { valid_until: string };
}

/** The user's browser, sent along when a sync is triggered by the user ("Sync now"). */
export interface PsuContext {
  ipAddress?: string | undefined;
  userAgent?: string | undefined;
}

export interface AmountType {
  currency: string;
  /** Decimal string, always non-negative; the sign comes from credit_debit_indicator. */
  amount: string;
}

export interface Transaction {
  entry_reference?: string | null;
  transaction_id?: string | null;
  transaction_amount: AmountType;
  credit_debit_indicator: "CRDT" | "DBIT";
  status: "BOOK" | "PDNG" | "CNCL" | "HOLD" | "SCHD" | "RJCT" | "OTHR";
  booking_date?: string | null;
  value_date?: string | null;
  transaction_date?: string | null;
  creditor?: { name?: string | null } | null;
  creditor_account?: { iban?: string | null } | null;
  debtor?: { name?: string | null } | null;
  debtor_account?: { iban?: string | null } | null;
  remittance_information?: string[] | null;
  /** Free text the bank adds; some banks put the purpose here instead of remittance_information. */
  note?: string | null;
  reference_number?: string | null;
}

export interface TransactionsPage {
  transactions: Transaction[];
  continuation_key?: string | null;
}

export interface Balance {
  name?: string;
  balance_amount: AmountType;
  /** CLBD, ITBD, XPCD, … (ISO 20022 balance types). */
  balance_type: string;
  reference_date?: string | null;
  last_change_date_time?: string | null;
}

/** `GET /application`: what the control panel knows about the application a token belongs to. */
export interface ApplicationInfo {
  name: string;
  description?: string;
  kid: string;
  environment: "SANDBOX" | "PRODUCTION";
  redirect_urls: string[];
  active: boolean;
  countries?: string[];
  services?: string[];
}
