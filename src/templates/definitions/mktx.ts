/**
 * Market & price (MKTX) template copy, all locales. Example
 * translations, native review needed before production use.
 */
import type { EventTemplateCopy } from '../types';

export const MKTX_TEMPLATES: readonly EventTemplateCopy[] = [
  {
    code: 'MKTX-001',
    requiredFields: ['stock', 'target_price', 'current_price', 'direction'],
    optionalFields: [],
    copy: {
      en: {
        title: 'Price alert triggered',
        message: '{{stock}} is now {{currency current_price}}, {{direction_label}} your target of {{currency target_price}}.',
      },
      hi: {
        title: 'मूल्य अलर्ट',
        message: '{{stock}} अब {{currency current_price}} है, आपके लक्ष्य {{currency target_price}} से {{direction_label}}।',
      },
      mr: {
        title: 'किंमत इशारा',
        message: '{{stock}} आता {{currency current_price}} आहे, तुमच्या {{currency target_price}} लक्ष्याच्या {{direction_label}}.',
      },
      ta: {
        title: 'விலை எச்சரிக்கை',
        message: '{{stock}} இப்போது {{currency current_price}}, உங்கள் இலக்கு {{currency target_price}} க்கு {{direction_label}}.',
      },
      te: {
        title: 'ధర హెచ్చరిక',
        message: '{{stock}} ఇప్పుడు {{currency current_price}}, మీ లక్ష్యం {{currency target_price}} కంటే {{direction_label}}.',
      },
    },
  },
  {
    code: 'MKTX-002',
    requiredFields: ['stock', 'circuit_level'],
    optionalFields: ['trading_halt_duration'],
    copy: {
      en: {
        title: 'Circuit breaker hit',
        message: '{{stock}} hit the {{circuit_level}} circuit. Trading is halted for now.',
        detail: '{{#if trading_halt_duration}}Expected halt: {{trading_halt_duration}}.{{/if}}',
      },
      hi: {
        title: 'सर्किट ब्रेकर लगा',
        message: '{{stock}} {{circuit_level}} सर्किट पर पहुंचा। ट्रेडिंग फिलहाल रुकी है।',
      },
      mr: {
        title: 'सर्किट ब्रेकर लागला',
        message: '{{stock}} {{circuit_level}} सर्किटला पोहोचला. ट्रेडिंग सध्या थांबले आहे.',
      },
      ta: {
        title: 'சர்க்யூட் பிரேக்கர்',
        message: '{{stock}} {{circuit_level}} சர்க்யூட்டை எட்டியது. வர்த்தகம் தற்போது நிறுத்தப்பட்டுள்ளது.',
      },
      te: {
        title: 'సర్క్యూట్ బ్రేకర్',
        message: '{{stock}} {{circuit_level}} సర్క్యూట్‌ను చేరుకుంది. ట్రేడింగ్ ప్రస్తుతం నిలిపివేయబడింది.',
      },
    },
  },
  {
    code: 'MKTX-003',
    requiredFields: ['index_levels'],
    optionalFields: ['portfolio_overnight_change'],
    copy: {
      en: {
        title: 'Market update',
        message: 'Market update: {{index_summary}}.',
        detail: '{{#if portfolio_overnight_change}}Your portfolio overnight change: {{currency portfolio_overnight_change}}.{{/if}}',
      },
      hi: { title: 'बाज़ार अपडेट', message: 'बाज़ार अपडेट: {{index_summary}}।' },
      mr: { title: 'बाजार अपडेट', message: 'बाजार अपडेट: {{index_summary}}.' },
      ta: { title: 'சந்தை புதுப்பிப்பு', message: 'சந்தை புதுப்பிப்பு: {{index_summary}}.' },
      te: { title: 'మార్కెట్ అప్‌డేట్', message: 'మార్కెట్ అప్‌డేట్: {{index_summary}}.' },
    },
  },
  {
    code: 'MKTX-004',
    requiredFields: ['stock', 'new_milestone'],
    optionalFields: ['holding_status'],
    copy: {
      en: {
        title: '52-week milestone',
        message: '{{stock}} reached a new {{milestone_label}}.',
        detail: '{{#if holding_status}}Your holding: {{holding_status}}.{{/if}}',
      },
      hi: {
        title: '52-सप्ताह मील का पत्थर',
        message: '{{stock}} ने नया {{milestone_label}} बनाया।',
      },
      mr: {
        title: '52 आठवड्यांचा टप्पा',
        message: '{{stock}} ने नवीन {{milestone_label}} गाठला.',
      },
      ta: {
        title: '52 வார மைல்கல்',
        message: '{{stock}} புதிய {{milestone_label}} ஐ எட்டியது.',
      },
      te: {
        title: '52 వారాల మైలురాయి',
        message: '{{stock}} కొత్త {{milestone_label}} ను చేరుకుంది.',
      },
    },
  },
  {
    code: 'MKTX-005',
    requiredFields: ['company', 'date'],
    optionalFields: ['expected_eps', 'historical_eps'],
    copy: {
      en: {
        title: 'Earnings announcement',
        message: '{{company}} reports earnings on {{date date}}.',
        detail: '{{#if expected_eps}}Expected EPS: {{number expected_eps}}.{{/if}}{{#if historical_eps}} Previous EPS: {{number historical_eps}}.{{/if}}',
      },
      hi: {
        title: 'आय घोषणा',
        message: '{{company}} {{date date}} को आय घोषित करेगी।',
      },
      mr: {
        title: 'उत्पन्न घोषणा',
        message: '{{company}} {{date date}} रोजी उत्पन्न जाहीर करेल.',
      },
      ta: {
        title: 'வருவாய் அறிவிப்பு',
        message: '{{company}} {{date date}} அன்று வருவாயை அறிவிக்கும்.',
      },
      te: {
        title: 'ఆదాయ ప్రకటన',
        message: '{{company}} {{date date}} న ఆదాయాన్ని ప్రకటిస్తుంది.',
      },
    },
  },
];
