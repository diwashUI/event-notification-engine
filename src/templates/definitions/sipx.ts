/**
 * SIP & investment (SIPX) template copy, all locales. Example
 * translations, native review needed before production use.
 */
import type { EventTemplateCopy } from '../types';

export const SIPX_TEMPLATES: readonly EventTemplateCopy[] = [
  {
    code: 'SIPX-001',
    requiredFields: ['fund_name', 'amount', 'date'],
    optionalFields: ['bank_balance_check'],
    copy: {
      en: {
        title: 'SIP due soon',
        message: 'Your {{fund_name}} SIP of {{currency amount}} is due on {{date date}}. Please keep your bank balance ready.',
        detail: '{{#if bank_balance_check}}Balance check: {{bank_balance_check}}.{{/if}}',
      },
      hi: {
        title: 'SIP जल्द देय है',
        message: 'आपकी {{fund_name}} SIP {{currency amount}} {{date date}} को देय है। कृपया बैंक शेष तैयार रखें।',
      },
      mr: {
        title: 'SIP लवकरच देय आहे',
        message: 'तुमची {{fund_name}} SIP {{currency amount}} {{date date}} रोजी देय आहे. कृपया बँक शिल्लक तयार ठेवा.',
      },
      ta: {
        title: 'SIP விரைவில் செலுத்த வேண்டும்',
        message: 'உங்கள் {{fund_name}} SIP {{currency amount}} {{date date}} அன்று செலுத்த வேண்டும். வங்கி இருப்பைத் தயாராக வைத்திருங்கள்.',
      },
      te: {
        title: 'SIP త్వరలో చెల్లించాలి',
        message: 'మీ {{fund_name}} SIP {{currency amount}} {{date date}} న చెల్లించాలి. దయచేసి బ్యాంక్ నిల్వ సిద్ధంగా ఉంచండి.',
      },
    },
  },
  {
    code: 'SIPX-002',
    requiredFields: ['fund_name', 'units_allotted', 'nav', 'total_investment'],
    optionalFields: [],
    copy: {
      en: {
        title: 'SIP executed',
        message: '{{fund_name}} SIP done. {{number units_allotted}} units at NAV {{currency nav}}. Total invested {{currency total_investment}}.',
      },
      hi: {
        title: 'SIP पूरा हुआ',
        message: '{{fund_name}} SIP पूरा हुआ। NAV {{currency nav}} पर {{number units_allotted}} यूनिट। कुल निवेश {{currency total_investment}}।',
      },
      mr: {
        title: 'SIP पूर्ण झाला',
        message: '{{fund_name}} SIP पूर्ण झाला. NAV {{currency nav}} ला {{number units_allotted}} युनिट्स. एकूण गुंतवणूक {{currency total_investment}}.',
      },
      ta: {
        title: 'SIP நிறைவேற்றப்பட்டது',
        message: '{{fund_name}} SIP முடிந்தது. NAV {{currency nav}} இல் {{number units_allotted}} யூனிட்கள். மொத்த முதலீடு {{currency total_investment}}.',
      },
      te: {
        title: 'SIP పూర్తయింది',
        message: '{{fund_name}} SIP పూర్తయింది. NAV {{currency nav}} వద్ద {{number units_allotted}} యూనిట్లు. మొత్తం పెట్టుబడి {{currency total_investment}}.',
      },
    },
  },
  {
    code: 'SIPX-003',
    requiredFields: ['reason', 'action_required'],
    optionalFields: ['retry_date'],
    copy: {
      en: {
        title: 'SIP failed',
        message: 'Your SIP failed. Reason: {{reason}}. {{action_required}}.',
        detail: '{{#if retry_date}}We will retry on {{date retry_date}}.{{/if}}',
      },
      hi: {
        title: 'SIP विफल हुआ',
        message: 'आपका SIP विफल हुआ। कारण: {{reason}}। {{action_required}}।',
      },
      mr: {
        title: 'SIP अयशस्वी झाला',
        message: 'तुमचा SIP अयशस्वी झाला. कारण: {{reason}}. {{action_required}}.',
      },
      ta: {
        title: 'SIP தோல்வியடைந்தது',
        message: 'உங்கள் SIP தோல்வியடைந்தது. காரணம்: {{reason}}. {{action_required}}.',
      },
      te: {
        title: 'SIP విఫలమైంది',
        message: 'మీ SIP విఫలమైంది. కారణం: {{reason}}. {{action_required}}.',
      },
    },
  },
  {
    code: 'SIPX-004',
    requiredFields: ['current_amount', 'suggested_increase'],
    optionalFields: ['goal_impact'],
    copy: {
      en: {
        title: 'Step up your SIP',
        message: 'Your SIP is {{currency current_amount}}. A step-up of {{currency suggested_increase}} can help you reach your goal sooner.',
        detail: '{{#if goal_impact}}Goal impact: {{goal_impact}}.{{/if}}',
      },
      hi: {
        title: 'अपना SIP बढ़ाएं',
        message: 'आपका SIP {{currency current_amount}} है। {{currency suggested_increase}} की वृद्धि से लक्ष्य जल्दी पूरा हो सकता है।',
      },
      mr: {
        title: 'तुमचा SIP वाढवा',
        message: 'तुमचा SIP {{currency current_amount}} आहे. {{currency suggested_increase}} वाढीमुळे ध्येय लवकर पूर्ण होऊ शकते.',
      },
      ta: {
        title: 'உங்கள் SIP ஐ அதிகரிக்கவும்',
        message: 'உங்கள் SIP {{currency current_amount}}. {{currency suggested_increase}} அதிகரிப்பு இலக்கை விரைவில் அடைய உதவும்.',
      },
      te: {
        title: 'మీ SIP పెంచండి',
        message: 'మీ SIP {{currency current_amount}}. {{currency suggested_increase}} పెంపు లక్ష్యాన్ని త్వరగా చేరుకోవడానికి సహాయపడుతుంది.',
      },
    },
  },
  {
    code: 'SIPX-005',
    requiredFields: ['goal_name', 'percent_complete'],
    optionalFields: ['projected_completion'],
    copy: {
      en: {
        title: 'Goal milestone reached',
        message: 'Great progress on {{goal_name}}: {{percent percent_complete}} complete, {{percent remaining_percent}} to go.',
        detail: '{{#if projected_completion}}Projected completion: {{date projected_completion}}.{{/if}}',
      },
      hi: {
        title: 'लक्ष्य मील का पत्थर',
        message: '{{goal_name}} पर अच्छी प्रगति: {{percent percent_complete}} पूरा, {{percent remaining_percent}} बाकी।',
      },
      mr: {
        title: 'ध्येय टप्पा गाठला',
        message: '{{goal_name}} वर चांगली प्रगती: {{percent percent_complete}} पूर्ण, {{percent remaining_percent}} बाकी.',
      },
      ta: {
        title: 'இலக்கு மைல்கல் எட்டப்பட்டது',
        message: '{{goal_name}} இல் நல்ல முன்னேற்றம்: {{percent percent_complete}} முடிந்தது, {{percent remaining_percent}} மீதம்.',
      },
      te: {
        title: 'లక్ష్య మైలురాయి చేరుకుంది',
        message: '{{goal_name}} పై మంచి పురోగతి: {{percent percent_complete}} పూర్తయింది, {{percent remaining_percent}} మిగిలింది.',
      },
    },
  },
];
