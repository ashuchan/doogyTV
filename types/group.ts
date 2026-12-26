export interface CustomGroup {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  icon?: string;
  color?: string;
  channelIds: string[];
}
