import { store } from './store';
import { pluginI18n } from './plugins';

const bn: Record<string, string> = {
  Home: 'হোম', Dashboard: 'ড্যাশবোর্ড', Approvals: 'অনুমোদন', 'Procure & Receive': 'ক্রয় ও গ্রহণ', Gate: 'গেট', Weighbridge: 'ওজন স্কেল',
  'Scrap Yard': 'স্ক্র্যাপ ইয়ার্ড', Procurement: 'ক্রয়', Production: 'উৎপাদন', 'Melt Shop': 'মেল্ট শপ', 'Rolling Mill': 'রোলিং মিল', Quality: 'মান নিয়ন্ত্রণ',
  Inventory: 'মজুদ', Sales: 'বিক্রয়', 'DO Desk': 'ডিও ডেস্ক', Dealers: 'ডিলার', Payments: 'পেমেন্ট', Dispatch: 'ডেলিভারি', Finance: 'হিসাব',
  'Finance & Costing': 'হিসাব ও খরচ', Control: 'নিয়ন্ত্রণ', 'Audit & Fraud': 'অডিট ও জালিয়াতি', Masters: 'মাস্টার ডেটা', 'Sign out': 'সাইন আউট',
  'Executive cockpit': 'নির্বাহী ড্যাশবোর্ড', Today: 'আজ', Yesterday: 'গতকাল', MTD: 'মাসের শুরু থেকে', 'Liquid steel': 'তরল ইস্পাত', Billet: 'বিলেট',
  Rebar: 'রড', 'Sales MT': 'বিক্রয় (টন)', 'Sales value': 'বিক্রয় মূল্য', Collection: 'আদায়', Alerts: 'সতর্কতা', 'Scrap stock': 'স্ক্র্যাপ মজুদ',
  'FG stock by size': 'সাইজ অনুযায়ী রড মজুদ', 'Key ratios': 'মূল অনুপাত', 'Production vs dispatch (14 days)': 'উৎপাদন বনাম ডেলিভারি (১৪ দিন)',
  'Sales by zone (MTD)': 'জোন অনুযায়ী বিক্রয় (মাস)', Receivables: 'পাওনা', Payables: 'দেনা', 'Vehicles inside': 'ভেতরে গাড়ি',
  'Ask IspatOne': 'ইস্পাতওয়ান-কে জিজ্ঞাসা', Search: 'খুঁজুন', Save: 'সংরক্ষণ', Cancel: 'বাতিল', Approve: 'অনুমোদন', Reject: 'প্রত্যাখ্যান',
  'Melt yield': 'মেল্ট ইল্ড', 'Casting yield': 'কাস্টিং ইল্ড', 'Rolling yield': 'রোলিং ইল্ড', 'kWh / MT': 'কিলোওয়াট-ঘণ্টা / টন', 'Cost / MT': 'খরচ / টন',
  'Realisation / MT': 'আদায় মূল্য / টন', 'Days of cover': 'দিনের মজুদ', Released: 'ছাড়কৃত', 'QC hold': 'QC আটক', Blocked: 'আটক',
  'Verify a bundle': 'বান্ডেল যাচাই', Authentic: 'আসল', 'Not recognised': 'চেনা যায়নি', 'Mill Test Certificate': 'মিল টেস্ট সার্টিফিকেট',
  Overview: 'সারসংক্ষেপ', 'Buy & receive': 'ক্রয় ও গ্রহণ', 'Plan & produce': 'পরিকল্পনা ও উৎপাদন', 'Value-added lines': 'মূল্য সংযোজিত লাইন',
  'Upkeep & energy': 'রক্ষণাবেক্ষণ ও জ্বালানি', 'Sell & deliver': 'বিক্রয় ও ডেলিভারি', 'Finance & tax': 'হিসাব ও কর', 'People & ESG': 'জনবল ও ইএসজি',
  Governance: 'সুশাসন ও নিয়ন্ত্রণ', Portals: 'পোর্টাল', 'Compliance calendar': 'কমপ্লায়েন্স ক্যালেন্ডার',
  'Price list': 'মূল্য তালিকা', 'New DO': 'নতুন ডিও', 'Delivery orders': 'ডেলিভারি অর্ডার', 'Stock availability': 'মজুদ প্রাপ্যতা',
};

export const t = (s: string) => (store.lang === 'bn' ? bn[s] ?? pluginI18n[s] ?? s : s);
