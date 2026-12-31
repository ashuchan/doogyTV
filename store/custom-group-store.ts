import { create } from "zustand";
import { CustomGroup } from "@/types/group";
import { catalogDb } from "@/services/catalog-db";

const EMPTY_GROUP_COUNTS: Record<string, number> = Object.create(null);
const groupCountCache = new WeakMap<CustomGroup[], Record<string, number>>();

export function getGroupCountMap(groups: CustomGroup[]): Record<string, number> {
  if (!Array.isArray(groups)) return EMPTY_GROUP_COUNTS;
  const cached = groupCountCache.get(groups);
  if (cached) return cached;
  const counts: Record<string, number> = Object.create(null);
  for (const grp of groups) {
    if (!grp || !Array.isArray(grp.channelIds)) continue;
    const seen = new Set<string>();
    for (const id of grp.channelIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      counts[id] = (counts[id] ?? 0) + 1;
    }
  }
  groupCountCache.set(groups, counts);
  return counts;
}

export interface CustomGroupState {
  groups: CustomGroup[];
  selectedGroupId: string | null;
  createGroup: (name: string, icon?: string) => CustomGroup;
  renameGroup: (groupId: string, newName: string) => void;
  deleteGroup: (groupId: string) => void;
  addChannelToGroup: (groupId: string, channelId: string) => void;
  removeChannelFromGroup: (groupId: string, channelId: string) => void;
  toggleChannelInGroup: (groupId: string, channelId: string) => void;
  getGroupsForChannel: (channelId: string) => CustomGroup[];
  isChannelInGroup: (groupId: string, channelId: string) => boolean;
  setSelectedGroupId: (groupId: string | null) => void;
  syncFromDb: () => Promise<void>;
}

function generateGroupId(): string {
  return "group-" + Math.random().toString(36).substring(2, 9) + "-" + Date.now().toString(36);
}

export const useCustomGroupStore = create<CustomGroupState>()((set, get) => ({
  groups: [],
  selectedGroupId: null,

  createGroup: (name: string, icon: string = "🐾") => {
    const trimmed = name.trim();
    const newGroup: CustomGroup = {
      id: generateGroupId(),
      name: trimmed || "My Channel Group",
      icon,
      channelIds: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    set((state) => ({
      groups: [...state.groups, newGroup],
    }));

    catalogDb.createCustomGroup(newGroup.id, newGroup.name).catch(console.error);

    return newGroup;
  },

  renameGroup: (groupId: string, newName: string) => {
    const trimmed = newName.trim();
    if (!trimmed) return;

    set((state) => ({
      groups: state.groups.map((grp) =>
        grp.id === groupId
          ? { ...grp, name: trimmed, updatedAt: Date.now() }
          : grp
      ),
    }));

    catalogDb.renameCustomGroup(groupId, trimmed).catch(console.error);
  },

  deleteGroup: (groupId: string) => {
    set((state) => ({
      groups: state.groups.filter((grp) => grp.id !== groupId),
      selectedGroupId: state.selectedGroupId === groupId ? null : state.selectedGroupId,
    }));

    catalogDb.deleteCustomGroup(groupId).catch(console.error);
  },

  addChannelToGroup: (groupId: string, channelId: string) => {
    set((state) => ({
      groups: state.groups.map((grp) => {
        if (grp.id === groupId) {
          if (grp.channelIds.includes(channelId)) return grp;
          return {
            ...grp,
            channelIds: [...grp.channelIds, channelId],
            updatedAt: Date.now(),
          };
        }
        return grp;
      }),
    }));

    catalogDb.addChannelToCustomGroup(groupId, channelId).catch(console.error);
  },

  removeChannelFromGroup: (groupId: string, channelId: string) => {
    set((state) => ({
      groups: state.groups.map((grp) => {
        if (grp.id === groupId) {
          return {
            ...grp,
            channelIds: grp.channelIds.filter((id) => id !== channelId),
            updatedAt: Date.now(),
          };
        }
        return grp;
      }),
    }));

    catalogDb.removeChannelFromCustomGroup(groupId, channelId).catch(console.error);
  },

  toggleChannelInGroup: (groupId: string, channelId: string) => {
    const { groups } = get();
    const targetGroup = groups.find((g) => g.id === groupId);
    if (!targetGroup) return;

    if (targetGroup.channelIds.includes(channelId)) {
      get().removeChannelFromGroup(groupId, channelId);
    } else {
      get().addChannelToGroup(groupId, channelId);
    }
  },

  getGroupsForChannel: (channelId: string) => {
    const { groups } = get();
    return groups.filter((g) => g.channelIds.includes(channelId));
  },

  isChannelInGroup: (groupId: string, channelId: string) => {
    const { groups } = get();
    const target = groups.find((g) => g.id === groupId);
    return target ? target.channelIds.includes(channelId) : false;
  },

  setSelectedGroupId: (groupId: string | null) => {
    set({ selectedGroupId: groupId });
  },

  syncFromDb: async () => {
    try {
      const dbGroups = await catalogDb.getCustomGroups();
      set({
        groups: dbGroups.map((g) => ({
          id: g.id,
          name: g.name,
          icon: "🐾",
          channelIds: g.channelIds,
          createdAt: g.createdAtMs,
          updatedAt: g.createdAtMs,
        })),
      });
    } catch (e) {
      console.error("[CustomGroupStore] Failed to sync from DB:", e);
    }
  },
}));

// Auto-sync on catalogDb hydration
catalogDb.onHydrated(() => {
  useCustomGroupStore.getState().syncFromDb().catch(console.error);
});
