// Professional icon set for the main menu (Lucide, ISC licence). Assigned by route so every screen —
// core or plug-in — gets a consistent, recognisable icon; unmapped items fall back to their own path icon.
import {
  PanelsTopLeft, PackageOpen, Factory, Cog, Gauge, TrendingUp, Landmark, Users, ShieldCheck, MonitorSmartphone,
  LayoutDashboard, CircleCheckBig, Sparkles, Activity, CalendarClock, Smartphone,
  ShoppingCart, Ship, DoorOpen, Weight, Recycle, Anchor,
  CalendarRange, Flame, Cylinder, FlaskConical, Boxes,
  Layers, Scissors, ArrowLeftRight, Wrench, Zap,
  ClipboardList, Handshake, Banknote, Truck, Contact, Store, Globe, FileSignature, Package, CarFront,
  BookOpenText, Receipt, ChartColumn, Calculator, Building2,
  IdCard, CircleUserRound, HardHat, Leaf,
  ShieldAlert, FileSearch, FolderOpen, Scale, MessageSquareWarning, Database,
  Building, Container, Signpost, UserCog,
} from 'lucide';

/** Lucide icon data: ['svg', attrs, [[tag, attrs], …]] */
export type IconNode = [string, Record<string, any>, [string, Record<string, any>][]];

export const SECTION_ICONS: Record<string, IconNode> = {
  overview: PanelsTopLeft, buy: PackageOpen, make: Factory, valueadd: Cog, maintain: Gauge,
  sell: TrendingUp, finance: Landmark, people: Users, govern: ShieldCheck, portals: MonitorSmartphone,
} as any;

export const ROUTE_ICONS: Record<string, IconNode> = {
  '/': LayoutDashboard, '/approvals': CircleCheckBig, '/ai': Sparkles, '/ai/live': Activity, '/compliance': CalendarClock, '/m': Smartphone,
  '/procurement': ShoppingCart, '/lc': Ship, '/gate': DoorOpen, '/weighbridge': Weight, '/yard': Recycle, '/shipbreak': Anchor,
  '/ppc': CalendarRange, '/melt': Flame, '/rolling': Cylinder, '/quality': FlaskConical, '/inventory': Boxes,
  '/flat': Layers, '/cutbend': Scissors, '/toll': ArrowLeftRight,
  '/maint': Wrench, '/energy': Zap,
  '/sales': ClipboardList, '/dealers': Handshake, '/payments': Banknote, '/dispatch': Truck, '/crm': Contact, '/depot': Store,
  '/export': Globe, '/tenders': FileSignature, '/byproducts': Package, '/fleet': CarFront,
  '/gl': BookOpenText, '/vat': Receipt, '/finance': ChartColumn, '/costing': Calculator, '/fixed-assets': Building2,
  '/hr': IdCard, '/ess': CircleUserRound, '/hse': HardHat, '/esg': Leaf,
  '/audit': ShieldAlert, '/internal-audit': FileSearch, '/documents': FolderOpen, '/legal': Scale, '/speak-up': MessageSquareWarning, '/masters': Database,
  '/portal/dealer': Building, '/portal/vendor': Container, '/portal/driver': Signpost, '/portal/desk': UserCog,
} as any;
