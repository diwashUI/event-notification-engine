export { createHandlebars, formatCurrency, truncateText } from './helpers';
export {
  BRAND,
  DERIVED_FIELDS,
  buildPersonalisationContext,
  type PersonalisationResult,
} from './personalisation';
export { TemplateRegistry, abBucket, type TemplateFilter } from './registry';
export { TemplateEngine, extractPlaceholders, missingRequiredFields } from './engine';
export {
  smsEncoding,
  smsLength,
  smsLimit,
  smsSegments,
  truncateSms,
  type SmsEncoding,
  type TruncatedSms,
} from './sms';
