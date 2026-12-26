import { useCustomGroupStore } from "../custom-group-store";

jest.mock("@react-native-async-storage/async-storage", () => ({
  getItem: jest.fn().mockResolvedValue(null),
  setItem: jest.fn().mockResolvedValue(null),
  removeItem: jest.fn().mockResolvedValue(null),
  clear: jest.fn().mockResolvedValue(null),
}));

describe("useCustomGroupStore", () => {
  beforeEach(() => {
    useCustomGroupStore.setState({
      groups: [],
      selectedGroupId: null,
    });
  });

  it("should initialize with an empty group list", () => {
    const state = useCustomGroupStore.getState();
    expect(state.groups).toEqual([]);
    expect(state.selectedGroupId).toBeNull();
  });

  it("should create a new custom group", () => {
    const { createGroup } = useCustomGroupStore.getState();
    const group = createGroup("Weekend Cartoons", "🎬");

    expect(group.name).toBe("Weekend Cartoons");
    expect(group.icon).toBe("🎬");
    expect(group.channelIds).toEqual([]);

    const state = useCustomGroupStore.getState();
    expect(state.groups).toHaveLength(1);
    expect(state.groups[0].id).toBe(group.id);
  });

  it("should rename an existing group", () => {
    const { createGroup, renameGroup } = useCustomGroupStore.getState();
    const group = createGroup("Old Name");
    renameGroup(group.id, "New Name");

    const state = useCustomGroupStore.getState();
    expect(state.groups[0].name).toBe("New Name");
  });

  it("should delete an existing group", () => {
    const { createGroup, deleteGroup } = useCustomGroupStore.getState();
    const group = createGroup("To Delete");
    expect(useCustomGroupStore.getState().groups).toHaveLength(1);

    deleteGroup(group.id);
    expect(useCustomGroupStore.getState().groups).toHaveLength(0);
  });

  it("should add channel to a group and avoid duplicates", () => {
    const { createGroup, addChannelToGroup } = useCustomGroupStore.getState();
    const group = createGroup("Sports");

    addChannelToGroup(group.id, "ch-1");
    expect(useCustomGroupStore.getState().groups[0].channelIds).toEqual(["ch-1"]);

    // Add again - should not duplicate
    addChannelToGroup(group.id, "ch-1");
    expect(useCustomGroupStore.getState().groups[0].channelIds).toEqual(["ch-1"]);

    // Add second channel
    addChannelToGroup(group.id, "ch-2");
    expect(useCustomGroupStore.getState().groups[0].channelIds).toEqual(["ch-1", "ch-2"]);
  });

  it("should allow a channel to belong to multiple groups", () => {
    const { createGroup, addChannelToGroup, getGroupsForChannel } = useCustomGroupStore.getState();
    const g1 = createGroup("Sports");
    const g2 = createGroup("HD Channels");
    const g3 = createGroup("Favorites Collection");

    addChannelToGroup(g1.id, "ch-1");
    addChannelToGroup(g2.id, "ch-1");

    const assigned = getGroupsForChannel("ch-1");
    expect(assigned).toHaveLength(2);
    expect(assigned.map((g) => g.id)).toContain(g1.id);
    expect(assigned.map((g) => g.id)).toContain(g2.id);
    expect(assigned.map((g) => g.id)).not.toContain(g3.id);
  });

  it("should toggle channel in and out of a group", () => {
    const { createGroup, toggleChannelInGroup, isChannelInGroup } = useCustomGroupStore.getState();
    const group = createGroup("News");

    expect(isChannelInGroup(group.id, "ch-1")).toBe(false);

    // Toggle ON
    toggleChannelInGroup(group.id, "ch-1");
    expect(isChannelInGroup(group.id, "ch-1")).toBe(true);

    // Toggle OFF
    toggleChannelInGroup(group.id, "ch-1");
    expect(isChannelInGroup(group.id, "ch-1")).toBe(false);
  });

  it("should remove channel from group", () => {
    const { createGroup, addChannelToGroup, removeChannelFromGroup } = useCustomGroupStore.getState();
    const group = createGroup("Movies");
    addChannelToGroup(group.id, "ch-1");
    addChannelToGroup(group.id, "ch-2");

    removeChannelFromGroup(group.id, "ch-1");
    expect(useCustomGroupStore.getState().groups[0].channelIds).toEqual(["ch-2"]);
  });
});
