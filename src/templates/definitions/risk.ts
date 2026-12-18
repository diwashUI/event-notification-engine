/**
 * Risk & margin (RISK) template copy, all locales. Critical copy leads
 * with the amount and the deadline so SMS truncation can never hide the
 * facts that matter. Example translations, native review needed.
 */
import type { EventTemplateCopy } from '../types';

export const RISK_TEMPLATES: readonly EventTemplateCopy[] = [
  {
    code: 'RISK-001',
    requiredFields: ['shortfall_amount', 'deadline', 'liquidation_risk'],
    optionalFields: [],
    copy: {
      en: {
        title: 'Margin call warning',
        message: 'Margin shortfall {{currency shortfall_amount}}. Add funds by {{datetime deadline}} to avoid liquidation. Risk: {{liquidation_risk}}.',
      },
      hi: {
        title: 'मार्जिन कॉल चेतावनी',
        message: 'मार्जिन कमी {{currency shortfall_amount}} है। परिसमापन से बचने के लिए {{datetime deadline}} तक राशि जोड़ें। जोखिम: {{liquidation_risk}}।',
      },
      mr: {
        title: 'मार्जिन कॉल इशारा',
        message: 'मार्जिन तूट {{currency shortfall_amount}} आहे. लिक्विडेशन टाळण्यासाठी {{datetime deadline}} पर्यंत रक्कम भरा. धोका: {{liquidation_risk}}.',
      },
      ta: {
        title: 'மார்ஜின் அழைப்பு எச்சரிக்கை',
        message: 'மார்ஜின் பற்றாக்குறை {{currency shortfall_amount}}. கலைப்பைத் தவிர்க்க {{datetime deadline}} க்குள் நிதி சேர்க்கவும். ஆபத்து: {{liquidation_risk}}.',
      },
      te: {
        title: 'మార్జిన్ కాల్ హెచ్చరిక',
        message: 'మార్జిన్ లోటు {{currency shortfall_amount}}. లిక్విడేషన్ నివారించడానికి {{datetime deadline}} లోపు నిధులు జోడించండి. ప్రమాదం: {{liquidation_risk}}.',
      },
    },
  },
  {
    code: 'RISK-002',
    requiredFields: ['shortfall_amount', 'action_required', 'auto_square_off_time'],
    optionalFields: [],
    copy: {
      en: {
        title: 'Margin shortfall: action needed',
        message: 'Shortfall {{currency shortfall_amount}}. {{action_required}} before auto square-off at {{datetime auto_square_off_time}}.',
      },
      hi: {
        title: 'मार्जिन कमी: कार्रवाई जरूरी',
        message: 'कमी {{currency shortfall_amount}} है। {{datetime auto_square_off_time}} पर ऑटो स्क्वेयर-ऑफ से पहले {{action_required}}।',
      },
      mr: {
        title: 'मार्जिन तूट: कारवाई आवश्यक',
        message: 'तूट {{currency shortfall_amount}} आहे. {{datetime auto_square_off_time}} ला ऑटो स्क्वेअर-ऑफपूर्वी {{action_required}}.',
      },
      ta: {
        title: 'மார்ஜின் பற்றாக்குறை: நடவடிக்கை தேவை',
        message: 'பற்றாக்குறை {{currency shortfall_amount}}. {{datetime auto_square_off_time}} தானியங்கி முடிவுக்கு முன் {{action_required}}.',
      },
      te: {
        title: 'మార్జిన్ లోటు: చర్య అవసరం',
        message: 'లోటు {{currency shortfall_amount}}. {{datetime auto_square_off_time}} ఆటో స్క్వేర్-ఆఫ్‌కు ముందు {{action_required}}.',
      },
    },
  },
  {
    code: 'RISK-003',
    requiredFields: ['positions_closed', 'pnl_impact', 'remaining_positions'],
    optionalFields: [],
    copy: {
      en: {
        title: 'Positions squared off',
        message: 'Closed: {{join positions_closed ", "}}. P/L impact {{currency pnl_impact}} ({{pnl_direction}}). Remaining positions {{remaining_positions}}.',
      },
      hi: {
        title: 'पोजीशन बंद की गईं',
        message: 'बंद: {{join positions_closed ", "}}। लाभ/हानि प्रभाव {{currency pnl_impact}} ({{pnl_direction}})। शेष पोजीशन {{remaining_positions}}।',
      },
      mr: {
        title: 'पोझिशन्स बंद केल्या',
        message: 'बंद: {{join positions_closed ", "}}. नफा/तोटा परिणाम {{currency pnl_impact}} ({{pnl_direction}}). उर्वरित पोझिशन्स {{remaining_positions}}.',
      },
      ta: {
        title: 'நிலைகள் முடிக்கப்பட்டன',
        message: 'முடிக்கப்பட்டவை: {{join positions_closed ", "}}. லாபம்/நஷ்டம் {{currency pnl_impact}} ({{pnl_direction}}). மீதமுள்ள நிலைகள் {{remaining_positions}}.',
      },
      te: {
        title: 'పొజిషన్లు మూసివేయబడ్డాయి',
        message: 'మూసివేసినవి: {{join positions_closed ", "}}. లాభం/నష్టం {{currency pnl_impact}} ({{pnl_direction}}). మిగిలిన పొజిషన్లు {{remaining_positions}}.',
      },
    },
  },
  {
    code: 'RISK-004',
    requiredFields: ['risk_metric_breached', 'affected_holdings'],
    optionalFields: ['suggestion'],
    copy: {
      en: {
        title: 'Portfolio risk alert',
        message: 'Risk limit breached: {{risk_metric_breached}}. Affected: {{join affected_holdings ", "}}.',
        detail: '{{#if suggestion}}Suggestion: {{suggestion}}.{{/if}}',
      },
      hi: {
        title: 'पोर्टफोलियो जोखिम अलर्ट',
        message: 'जोखिम सीमा पार हुई: {{risk_metric_breached}}। प्रभावित: {{join affected_holdings ", "}}।',
      },
      mr: {
        title: 'पोर्टफोलिओ धोका इशारा',
        message: 'धोका मर्यादा ओलांडली: {{risk_metric_breached}}. प्रभावित: {{join affected_holdings ", "}}.',
      },
      ta: {
        title: 'போர்ட்ஃபோலியோ ஆபத்து எச்சரிக்கை',
        message: 'ஆபத்து வரம்பு மீறப்பட்டது: {{risk_metric_breached}}. பாதிக்கப்பட்டவை: {{join affected_holdings ", "}}.',
      },
      te: {
        title: 'పోర్ట్‌ఫోలియో ప్రమాద హెచ్చరిక',
        message: 'ప్రమాద పరిమితి దాటింది: {{risk_metric_breached}}. ప్రభావితం: {{join affected_holdings ", "}}.',
      },
    },
  },
  {
    code: 'RISK-005',
    requiredFields: ['over_concentrated_sector_or_stock', 'allocation_percent'],
    optionalFields: [],
    copy: {
      en: {
        title: 'Concentration alert',
        message: '{{over_concentrated_sector_or_stock}} is {{percent allocation_percent}} of your portfolio. Consider diversifying.',
      },
      hi: {
        title: 'एकाग्रता अलर्ट',
        message: '{{over_concentrated_sector_or_stock}} आपके पोर्टफोलियो का {{percent allocation_percent}} है। विविधीकरण पर विचार करें।',
      },
      mr: {
        title: 'एकाग्रता इशारा',
        message: '{{over_concentrated_sector_or_stock}} तुमच्या पोर्टफोलिओच्या {{percent allocation_percent}} आहे. विविधीकरणाचा विचार करा.',
      },
      ta: {
        title: 'செறிவு எச்சரிக்கை',
        message: '{{over_concentrated_sector_or_stock}} உங்கள் போர்ட்ஃபோலியோவில் {{percent allocation_percent}} ஆகும். பன்முகப்படுத்துவதைக் கருதுங்கள்.',
      },
      te: {
        title: 'కేంద్రీకరణ హెచ్చరిక',
        message: '{{over_concentrated_sector_or_stock}} మీ పోర్ట్‌ఫోలియోలో {{percent allocation_percent}}. వైవిధ్యీకరణను పరిగణించండి.',
      },
    },
  },
];
