/**
 * Transaction (TXNX) template copy, all locales. Messages use required
 * payload fields only so they fit SMS/push; optional fields appear in the
 * detail clause on email/WhatsApp/in-app. Non-English copy is an example
 * translation and needs native review before production use.
 */
import type { EventTemplateCopy } from '../types';

export const TXNX_TEMPLATES: readonly EventTemplateCopy[] = [
  {
    code: 'TXNX-001',
    requiredFields: ['stock_name', 'qty', 'price', 'total'],
    optionalFields: ['portfolio_impact'],
    copy: {
      en: {
        title: 'Buy order executed',
        message: 'Bought {{qty}} {{stock_name}} at {{currency price}}. Total {{currency total}}.',
        detail: '{{#if portfolio_impact}}Portfolio impact: {{portfolio_impact}}.{{/if}}',
      },
      hi: {
        title: 'खरीद ऑर्डर पूरा हुआ',
        message: '{{qty}} {{stock_name}} {{currency price}} पर खरीदे गए। कुल {{currency total}}।',
      },
      mr: {
        title: 'खरेदी ऑर्डर पूर्ण झाला',
        message: '{{qty}} {{stock_name}} {{currency price}} ला खरेदी केले. एकूण {{currency total}}.',
      },
      ta: {
        title: 'வாங்கும் ஆர்டர் நிறைவேற்றப்பட்டது',
        message: '{{qty}} {{stock_name}} {{currency price}} விலையில் வாங்கப்பட்டது. மொத்தம் {{currency total}}.',
      },
      te: {
        title: 'కొనుగోలు ఆర్డర్ పూర్తయింది',
        message: '{{qty}} {{stock_name}} {{currency price}} వద్ద కొనుగోలు చేయబడింది. మొత్తం {{currency total}}.',
      },
    },
  },
  {
    code: 'TXNX-002',
    requiredFields: ['stock_name', 'qty', 'price', 'pnl'],
    optionalFields: ['tax_implication'],
    copy: {
      en: {
        title: 'Sell order executed',
        message: 'Sold {{qty}} {{stock_name}} at {{currency price}}. P/L {{currency pnl}} ({{pnl_direction}}).',
        detail: '{{#if tax_implication}}Tax note: {{tax_implication}}.{{/if}}',
      },
      hi: {
        title: 'बिक्री ऑर्डर पूरा हुआ',
        message: '{{qty}} {{stock_name}} {{currency price}} पर बेचे गए। लाभ/हानि {{currency pnl}} ({{pnl_direction}})।',
      },
      mr: {
        title: 'विक्री ऑर्डर पूर्ण झाला',
        message: '{{qty}} {{stock_name}} {{currency price}} ला विकले. नफा/तोटा {{currency pnl}} ({{pnl_direction}}).',
      },
      ta: {
        title: 'விற்பனை ஆர்டர் நிறைவேற்றப்பட்டது',
        message: '{{qty}} {{stock_name}} {{currency price}} விலையில் விற்கப்பட்டது. லாபம்/நஷ்டம் {{currency pnl}} ({{pnl_direction}}).',
      },
      te: {
        title: 'అమ్మకం ఆర్డర్ పూర్తయింది',
        message: '{{qty}} {{stock_name}} {{currency price}} వద్ద అమ్మబడింది. లాభం/నష్టం {{currency pnl}} ({{pnl_direction}}).',
      },
    },
  },
  {
    code: 'TXNX-003',
    requiredFields: ['reason_code'],
    optionalFields: ['alternative_action', 'support_link'],
    copy: {
      en: {
        title: 'Order rejected',
        message: 'Your order was rejected. Reason: {{reason_code}}.',
        detail: '{{#if alternative_action}}You can try: {{alternative_action}}.{{/if}}{{#if support_link}} Help: {{support_link}}{{/if}}',
      },
      hi: { title: 'ऑर्डर अस्वीकृत', message: 'आपका ऑर्डर अस्वीकृत हुआ। कारण: {{reason_code}}।' },
      mr: { title: 'ऑर्डर नाकारला', message: 'तुमचा ऑर्डर नाकारला गेला. कारण: {{reason_code}}.' },
      ta: { title: 'ஆர்டர் நிராகரிக்கப்பட்டது', message: 'உங்கள் ஆர்டர் நிராகரிக்கப்பட்டது. காரணம்: {{reason_code}}.' },
      te: { title: 'ఆర్డర్ తిరస్కరించబడింది', message: 'మీ ఆర్డర్ తిరస్కరించబడింది. కారణం: {{reason_code}}.' },
    },
  },
  {
    code: 'TXNX-004',
    requiredFields: ['company', 'amount', 'record_date', 'bank_account'],
    optionalFields: [],
    copy: {
      en: {
        title: 'Dividend credited',
        message: '{{company}} dividend of {{currency amount}} credited to {{bank_account}}. Record date {{date record_date}}.',
      },
      hi: {
        title: 'लाभांश जमा हुआ',
        message: '{{company}} का {{currency amount}} लाभांश {{bank_account}} में जमा हुआ। रिकॉर्ड तिथि {{date record_date}}।',
      },
      mr: {
        title: 'लाभांश जमा झाला',
        message: '{{company}} चा {{currency amount}} लाभांश {{bank_account}} मध्ये जमा झाला. रेकॉर्ड तारीख {{date record_date}}.',
      },
      ta: {
        title: 'ஈவுத்தொகை வரவு வைக்கப்பட்டது',
        message: '{{company}} ஈவுத்தொகை {{currency amount}} {{bank_account}} இல் வரவு வைக்கப்பட்டது. பதிவு தேதி {{date record_date}}.',
      },
      te: {
        title: 'డివిడెండ్ జమ అయింది',
        message: '{{company}} డివిడెండ్ {{currency amount}} {{bank_account}} లో జమ అయింది. రికార్డు తేదీ {{date record_date}}.',
      },
    },
  },
  {
    code: 'TXNX-005',
    requiredFields: ['amount', 'source', 'available_balance'],
    optionalFields: [],
    copy: {
      en: {
        title: 'Funds deposited',
        message: '{{currency amount}} received from {{source}}. Available balance {{currency available_balance}}.',
      },
      hi: {
        title: 'राशि जमा हुई',
        message: '{{source}} से {{currency amount}} प्राप्त हुए। उपलब्ध शेष {{currency available_balance}}।',
      },
      mr: {
        title: 'रक्कम जमा झाली',
        message: '{{source}} कडून {{currency amount}} मिळाले. उपलब्ध शिल्लक {{currency available_balance}}.',
      },
      ta: {
        title: 'நிதி வரவு வைக்கப்பட்டது',
        message: '{{source}} இலிருந்து {{currency amount}} பெறப்பட்டது. கிடைக்கும் இருப்பு {{currency available_balance}}.',
      },
      te: {
        title: 'నిధులు జమ అయ్యాయి',
        message: '{{source}} నుండి {{currency amount}} అందాయి. అందుబాటులో ఉన్న నిల్వ {{currency available_balance}}.',
      },
    },
  },
];
