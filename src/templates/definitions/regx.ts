/**
 * Regulatory & compliance (REGX) template copy, all locales. Links are
 * payload fields, never hardcoded URLs. Example translations, native
 * review needed before production use.
 */
import type { EventTemplateCopy } from '../types';

export const REGX_TEMPLATES: readonly EventTemplateCopy[] = [
  {
    code: 'REGX-001',
    requiredFields: ['expiry_date', 'documents_needed', 'submission_link'],
    optionalFields: [],
    copy: {
      en: {
        title: 'KYC expiry warning',
        message: 'Your KYC expires on {{date expiry_date}}. Please submit {{join documents_needed ", "}} here: {{submission_link}}',
      },
      hi: {
        title: 'KYC समाप्ति चेतावनी',
        message: 'आपका KYC {{date expiry_date}} को समाप्त होगा। कृपया {{join documents_needed ", "}} यहां जमा करें: {{submission_link}}',
      },
      mr: {
        title: 'KYC मुदत इशारा',
        message: 'तुमचे KYC {{date expiry_date}} रोजी संपेल. कृपया {{join documents_needed ", "}} येथे सादर करा: {{submission_link}}',
      },
      ta: {
        title: 'KYC காலாவதி எச்சரிக்கை',
        message: 'உங்கள் KYC {{date expiry_date}} அன்று காலாவதியாகும். {{join documents_needed ", "}} ஐ இங்கே சமர்ப்பிக்கவும்: {{submission_link}}',
      },
      te: {
        title: 'KYC గడువు హెచ్చరిక',
        message: 'మీ KYC {{date expiry_date}} న గడువు ముగుస్తుంది. దయచేసి {{join documents_needed ", "}} ఇక్కడ సమర్పించండి: {{submission_link}}',
      },
    },
  },
  {
    code: 'REGX-002',
    requiredFields: ['current_nominee_status', 'deadline', 'link'],
    optionalFields: [],
    copy: {
      en: {
        title: 'Nominee update reminder',
        message: 'Nominee status: {{current_nominee_status}}. Please update by {{date deadline}}: {{link}}',
      },
      hi: {
        title: 'नामित व्यक्ति अपडेट',
        message: 'नामित स्थिति: {{current_nominee_status}}। कृपया {{date deadline}} तक अपडेट करें: {{link}}',
      },
      mr: {
        title: 'नामनिर्देशित अपडेट',
        message: 'नामनिर्देशित स्थिती: {{current_nominee_status}}. कृपया {{date deadline}} पर्यंत अपडेट करा: {{link}}',
      },
      ta: {
        title: 'நாமினி புதுப்பிப்பு',
        message: 'நாமினி நிலை: {{current_nominee_status}}. {{date deadline}} க்குள் புதுப்பிக்கவும்: {{link}}',
      },
      te: {
        title: 'నామినీ అప్‌డేట్',
        message: 'నామినీ స్థితి: {{current_nominee_status}}. దయచేసి {{date deadline}} లోపు అప్‌డేట్ చేయండి: {{link}}',
      },
    },
  },
  {
    code: 'REGX-003',
    requiredFields: ['trade_date', 'pdf_attachment'],
    optionalFields: ['summary'],
    copy: {
      en: {
        title: 'Contract note generated',
        message: 'Your contract note for {{date trade_date}} is ready: {{pdf_attachment}}',
        detail: '{{#if summary}}Summary: {{summary}}.{{/if}}',
      },
      hi: {
        title: 'कॉन्ट्रैक्ट नोट तैयार',
        message: '{{date trade_date}} का आपका कॉन्ट्रैक्ट नोट तैयार है: {{pdf_attachment}}',
      },
      mr: {
        title: 'कॉन्ट्रॅक्ट नोट तयार',
        message: '{{date trade_date}} ची तुमची कॉन्ट्रॅक्ट नोट तयार आहे: {{pdf_attachment}}',
      },
      ta: {
        title: 'ஒப்பந்த குறிப்பு தயார்',
        message: '{{date trade_date}} க்கான உங்கள் ஒப்பந்த குறிப்பு தயார்: {{pdf_attachment}}',
      },
      te: {
        title: 'కాంట్రాక్ట్ నోట్ సిద్ధం',
        message: '{{date trade_date}} కోసం మీ కాంట్రాక్ట్ నోట్ సిద్ధంగా ఉంది: {{pdf_attachment}}',
      },
    },
  },
  {
    code: 'REGX-004',
    requiredFields: ['period', 'download_link'],
    optionalFields: ['key_figures'],
    copy: {
      en: {
        title: 'Tax statement available',
        message: 'Your tax statement for {{period}} is ready. Download: {{download_link}}',
        detail: '{{#if key_figures}}Key figures are included in the statement.{{/if}}',
      },
      hi: {
        title: 'कर विवरण उपलब्ध',
        message: '{{period}} का आपका कर विवरण तैयार है। डाउनलोड: {{download_link}}',
        detail: '{{#if key_figures}}मुख्य आंकड़े विवरण में शामिल हैं।{{/if}}',
      },
      mr: {
        title: 'कर विवरण उपलब्ध',
        message: '{{period}} चे तुमचे कर विवरण तयार आहे. डाउनलोड: {{download_link}}',
        detail: '{{#if key_figures}}मुख्य आकडे विवरणात आहेत.{{/if}}',
      },
      ta: {
        title: 'வரி அறிக்கை கிடைக்கிறது',
        message: '{{period}} க்கான உங்கள் வரி அறிக்கை தயார். பதிவிறக்கம்: {{download_link}}',
        detail: '{{#if key_figures}}முக்கிய புள்ளிவிவரங்கள் அறிக்கையில் உள்ளன.{{/if}}',
      },
      te: {
        title: 'పన్ను ప్రకటన అందుబాటులో ఉంది',
        message: '{{period}} కోసం మీ పన్ను ప్రకటన సిద్ధంగా ఉంది. డౌన్‌లోడ్: {{download_link}}',
        detail: '{{#if key_figures}}ముఖ్య గణాంకాలు ప్రకటనలో ఉన్నాయి.{{/if}}',
      },
    },
  },
  {
    code: 'REGX-005',
    requiredFields: ['change_summary', 'effective_date'],
    optionalFields: ['impact_on_user'],
    copy: {
      en: {
        title: 'Regulatory policy change',
        message: 'Policy change from {{date effective_date}}: {{change_summary}}.',
        detail: '{{#if impact_on_user}}What it means for you: {{impact_on_user}}.{{/if}}',
      },
      hi: {
        title: 'नियामक नीति परिवर्तन',
        message: '{{date effective_date}} से नीति परिवर्तन: {{change_summary}}।',
      },
      mr: {
        title: 'नियामक धोरण बदल',
        message: '{{date effective_date}} पासून धोरण बदल: {{change_summary}}.',
      },
      ta: {
        title: 'ஒழுங்குமுறை கொள்கை மாற்றம்',
        message: '{{date effective_date}} முதல் கொள்கை மாற்றம்: {{change_summary}}.',
      },
      te: {
        title: 'నియంత్రణ విధాన మార్పు',
        message: '{{date effective_date}} నుండి విధాన మార్పు: {{change_summary}}.',
      },
    },
  },
];
