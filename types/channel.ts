export interface Channel {
  id: string;
  name: string;
  url: string;
  logo?: string;
  category: string;
  group?: string;
  tvgId?: string;
  tvgName?: string;
  tvgLogo?: string;
  tvgShiftMin?: number;
  isLive?: boolean;
  source?: "iptv" | "jiotv";
  channelNumber?: number;
  language?: string;
  languages?: string[];
  isHD?: boolean;
  entitlement?: "free" | "plan_blocked";
  drmType?: string;
  isOrphanedJioTV?: boolean;
}