import React, { useState, useEffect, useRef } from "react";
import {
  StyleSheet,
  View,
  Text,
  Pressable,
  TextInput,
  ScrollView,
  KeyboardAvoidingView,
  Keyboard,
  Platform,
} from "react-native";
import { useTheme } from "@/context/theme-context";
import { Channel } from "@/types/channel";
import { CustomGroup } from "@/types/group";
import { useCustomGroupStore } from "@/store/custom-group-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { TVFocusable } from "@/components/TVFocusable";
import { TVModalContainer } from "@/components/TVModalContainer";
import { isTVDevice, isLargeScreen, getFontSize, isGoogleTV } from "@/utils/tv-utils";
import { Plus, CheckSquare, Square, Pencil, Trash2, Check, X } from "lucide-react-native";

const MODAL_SCOPE_ID = "add-to-group";

type GroupFocusTarget =
  | "input"
  | "create"
  | { row: number; col: "toggle" | "rename" | "delete" }
  | "edit-input"
  | "edit-save"
  | "edit-cancel"
  | "done";

interface AddToGroupModalProps {
  visible: boolean;
  channel: Channel | null;
  onClose: () => void;
}

export function AddToGroupModal({
  visible,
  channel,
  onClose,
}: AddToGroupModalProps) {
  const { colors } = useTheme();
  const groups = useCustomGroupStore((s) => s.groups);
  const createGroup = useCustomGroupStore((s) => s.createGroup);
  const renameGroup = useCustomGroupStore((s) => s.renameGroup);
  const deleteGroup = useCustomGroupStore((s) => s.deleteGroup);
  const toggleChannelInGroup = useCustomGroupStore((s) => s.toggleChannelInGroup);
  const isChannelInGroup = useCustomGroupStore((s) => s.isChannelInGroup);
  const pushFocusScope = useTVNavigationStore((s) => s.pushFocusScope);
  const popFocusScope = useTVNavigationStore((s) => s.popFocusScope);
  const topScope = useTVNavigationStore(
    (s) => s.focusScopeStack[s.focusScopeStack.length - 1]
  );

  const [newGroupName, setNewGroupName] = useState("");
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [focusTarget, setFocusTarget] = useState<GroupFocusTarget>("done");
  const inputRef = useRef<TextInput>(null);
  const editInputRef = useRef<TextInput>(null);

  const isOpen = visible && Boolean(channel);

  useEffect(() => {
    if (isOpen) {
      setEditingGroupId(null);
      setEditingName("");
      setFocusTarget(groups.length > 0 ? { row: 0, col: "toggle" } : "input");
      pushFocusScope(MODAL_SCOPE_ID);
      return () => {
        popFocusScope(MODAL_SCOPE_ID);
      };
    }
    return undefined;
  }, [isOpen, pushFocusScope, popFocusScope]);

  // Clamp focus target and edit state when groups change
  useEffect(() => {
    if (editingGroupId && !groups.some((g) => g.id === editingGroupId)) {
      setEditingGroupId(null);
      setEditingName("");
    }
    if (typeof focusTarget === "object" && focusTarget !== null) {
      if (groups.length === 0) {
        setFocusTarget("input");
      } else if (focusTarget.row >= groups.length) {
        setFocusTarget({ row: groups.length - 1, col: "toggle" });
      }
    }
  }, [groups, focusTarget, editingGroupId]);

  const handleCreateAndAdd = () => {
    if (!channel) return;
    const trimmed = newGroupName.trim();
    if (!trimmed) return;

    const newGroup = createGroup(trimmed);
    toggleChannelInGroup(newGroup.id, channel.id);
    setNewGroupName("");
    inputRef.current?.blur();
    editInputRef.current?.blur();
    Keyboard.dismiss();
  };

  const handleClose = () => {
    inputRef.current?.blur();
    editInputRef.current?.blur();
    Keyboard.dismiss();
    onClose();
  };

  const handleToggle = (groupId: string) => {
    if (!channel) return;
    toggleChannelInGroup(groupId, channel.id);
  };

  const startRename = (group: CustomGroup) => {
    setEditingGroupId(group.id);
    setEditingName(group.name);
    setFocusTarget("edit-input");
  };

  const cancelRename = (rowIndex?: number) => {
    const idx =
      rowIndex !== undefined
        ? rowIndex
        : groups.findIndex((g) => g.id === editingGroupId);
    inputRef.current?.blur();
    editInputRef.current?.blur();
    Keyboard.dismiss();
    setEditingGroupId(null);
    setEditingName("");
    if (groups.length === 0) {
      setFocusTarget("input");
    } else {
      setFocusTarget({ row: Math.max(0, Math.min(idx, groups.length - 1)), col: "toggle" });
    }
  };

  const confirmRename = (groupId: string, rowIndex: number) => {
    const trimmed = editingName.trim();
    if (!trimmed) return;
    inputRef.current?.blur();
    editInputRef.current?.blur();
    Keyboard.dismiss();
    renameGroup(groupId, trimmed);
    setEditingGroupId(null);
    setEditingName("");
    setFocusTarget({ row: Math.max(0, Math.min(rowIndex, groups.length - 1)), col: "toggle" });
  };

  const handleDeleteGroup = (groupId: string, rowIndex: number) => {
    if (editingGroupId === groupId) {
      setEditingGroupId(null);
      setEditingName("");
    }
    deleteGroup(groupId);
    if (groups.length <= 1) {
      setFocusTarget("input");
    } else {
      setFocusTarget({ row: Math.min(rowIndex, groups.length - 2), col: "toggle" });
    }
  };

  const isRowFocused = (row: number, col: "toggle" | "rename" | "delete") =>
    typeof focusTarget === "object" &&
    focusTarget !== null &&
    focusTarget.row === row &&
    focusTarget.col === col;

  useTVRemoteControl({
    active: isOpen && topScope === MODAL_SCOPE_ID,
    onUp: () => {
      if (editingGroupId !== null) return;
      if (focusTarget === "done") {
        setFocusTarget(
          groups.length > 0 ? { row: groups.length - 1, col: "toggle" } : "input"
        );
      } else if (typeof focusTarget === "object" && focusTarget !== null) {
        setFocusTarget(
          focusTarget.row > 0
            ? { row: focusTarget.row - 1, col: "toggle" }
            : "input"
        );
      }
    },
    onDown: () => {
      if (editingGroupId !== null) return;
      if (focusTarget === "input" || focusTarget === "create") {
        setFocusTarget(groups.length > 0 ? { row: 0, col: "toggle" } : "done");
      } else if (typeof focusTarget === "object" && focusTarget !== null) {
        setFocusTarget(
          focusTarget.row < groups.length - 1
            ? { row: focusTarget.row + 1, col: "toggle" }
            : "done"
        );
      }
    },
    onLeft: () => {
      if (editingGroupId !== null) {
        if (focusTarget === "edit-cancel") setFocusTarget("edit-save");
        else if (focusTarget === "edit-save") setFocusTarget("edit-input");
        return;
      }
      if (focusTarget === "create") {
        setFocusTarget("input");
      } else if (typeof focusTarget === "object" && focusTarget !== null) {
        if (focusTarget.col === "delete") {
          setFocusTarget({ row: focusTarget.row, col: "rename" });
        } else if (focusTarget.col === "rename") {
          setFocusTarget({ row: focusTarget.row, col: "toggle" });
        }
      }
    },
    onRight: () => {
      if (editingGroupId !== null) {
        if (focusTarget === "edit-input") setFocusTarget("edit-save");
        else if (focusTarget === "edit-save") setFocusTarget("edit-cancel");
        return;
      }
      if (focusTarget === "input") {
        setFocusTarget("create");
      } else if (typeof focusTarget === "object" && focusTarget !== null) {
        if (focusTarget.col === "toggle") {
          setFocusTarget({ row: focusTarget.row, col: "rename" });
        } else if (focusTarget.col === "rename") {
          setFocusTarget({ row: focusTarget.row, col: "delete" });
        }
      }
    },
    onSelect: () => {
      if (editingGroupId !== null) {
        const editIdx = groups.findIndex((g) => g.id === editingGroupId);
        if (focusTarget === "edit-input") {
          editInputRef.current?.focus();
        } else if (focusTarget === "edit-save" && editIdx >= 0) {
          confirmRename(editingGroupId, editIdx);
        } else if (focusTarget === "edit-cancel") {
          cancelRename(editIdx >= 0 ? editIdx : 0);
        }
        return;
      }
      if (focusTarget === "input") {
        inputRef.current?.focus();
      } else if (focusTarget === "create") {
        handleCreateAndAdd();
      } else if (typeof focusTarget === "object" && focusTarget !== null) {
        const targetGroup = groups[focusTarget.row];
        if (!targetGroup) return;
        if (focusTarget.col === "toggle") {
          handleToggle(targetGroup.id);
        } else if (focusTarget.col === "rename") {
          startRename(targetGroup);
        } else if (focusTarget.col === "delete") {
          handleDeleteGroup(targetGroup.id, focusTarget.row);
        }
      } else if (focusTarget === "done") {
        handleClose();
      }
    },
    onBack: () => {
      if (editingGroupId !== null) {
        cancelRename();
      } else {
        handleClose();
      }
    },
  });

  if (!isOpen || !channel) return null;

  const isTV = isTVDevice() || isGoogleTV();
  const isLarge = isLargeScreen();
  const inverted = colors.textInverted || "#12131C";
  const dangerColor = colors.error || "#FF7582";

  return (
    <TVModalContainer visible={visible}>
      <KeyboardAvoidingView
        style={styles.overlay}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <Pressable style={styles.backdrop} onPress={handleClose}>
          <Pressable
            style={[
              styles.dialog,
              {
                backgroundColor: colors.background || "#12131C",
                borderColor: colors.border,
              },
            ]}
            onPress={(e) => e.stopPropagation()}
          >
            <View style={styles.header}>
              <View style={[styles.badge, { backgroundColor: "rgba(255, 179, 56, 0.15)" }]}>
                <Text style={[styles.badgeText, { color: colors.primary }]}>📁 CUSTOM GROUPS</Text>
              </View>
              <Text
                style={[
                  styles.title,
                  { color: colors.text, fontSize: isTV || isLarge ? getFontSize(20) : 17 },
                ]}
                numberOfLines={1}
              >
                Add &quot;{channel.name}&quot; to Groups
              </Text>
              <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
                Select groups or create a new one. Channels can belong to multiple groups.
              </Text>
            </View>

            <View style={[styles.createContainer, { backgroundColor: colors.surface || colors.card }]}>
              <View style={styles.inputRow}>
                <TextInput
                  ref={inputRef}
                  style={[
                    styles.input,
                    {
                      backgroundColor: colors.background || "#12131C",
                      color: colors.text,
                      borderColor: isTV && focusTarget === "input" ? colors.primary : colors.border,
                      borderWidth: isTV && focusTarget === "input" ? 2.5 : 1,
                      fontSize: isTV || isLarge ? getFontSize(15) : 14,
                    },
                  ]}
                  placeholder="New group name (e.g. Sports, Cartoons)..."
                  placeholderTextColor={colors.textSecondary}
                  value={newGroupName}
                  onChangeText={setNewGroupName}
                  onSubmitEditing={handleCreateAndAdd}
                  returnKeyType="done"
                  disableFullscreenUI={true}
                  blurOnSubmit={true}
                  onFocus={() => setFocusTarget("input")}
                />
                {isTV ? (
                  <TVFocusable
                    isSpatialFocused={focusTarget === "create"}
                    style={[styles.createButton, { backgroundColor: colors.primary }]}
                    focusedStyle={{ borderColor: colors.text }}
                    onPress={handleCreateAndAdd}
                  >
                    <Plus size={18} color={inverted} />
                    <Text
                      style={[
                        styles.createButtonText,
                        { color: inverted, fontSize: getFontSize(14) },
                      ]}
                    >
                      Create
                    </Text>
                  </TVFocusable>
                ) : (
                  <Pressable
                    style={[styles.createButton, { backgroundColor: colors.primary }]}
                    onPress={handleCreateAndAdd}
                  >
                    <Plus size={16} color={inverted} />
                    <Text
                      style={[
                        styles.createButtonText,
                        { color: inverted, fontSize: isLarge ? 14 : 13 },
                      ]}
                    >
                      Create
                    </Text>
                  </Pressable>
                )}
              </View>
            </View>

            <Text style={[styles.sectionTitle, { color: colors.textSecondary }]}>
              EXISTING GROUPS ({groups.length})
            </Text>

            <ScrollView style={styles.groupList} contentContainerStyle={styles.groupListContent}>
              {groups.length === 0 ? (
                <View style={styles.emptyState}>
                  <Text style={styles.emptyEmoji}>🐾</Text>
                  <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
                    No custom groups yet. Type a group name above to create your first collection!
                  </Text>
                </View>
              ) : (
                groups.map((group, index) => {
                  const inGroup = isChannelInGroup(group.id, channel.id);

                  if (editingGroupId === group.id) {
                    return (
                      <View
                        key={group.id}
                        style={[
                          styles.groupRowContainer,
                          styles.editRow,
                          {
                            backgroundColor: colors.surface || colors.card,
                            borderColor: colors.primary,
                            borderWidth: 1.5,
                          },
                        ]}
                      >
                        <TextInput
                          ref={editInputRef}
                          testID={`rename-input-${group.id}`}
                          style={[
                            styles.input,
                            {
                              backgroundColor: colors.background || "#12131C",
                              color: colors.text,
                              borderColor:
                                isTV && focusTarget === "edit-input" ? colors.primary : colors.border,
                              borderWidth: isTV && focusTarget === "edit-input" ? 2.5 : 1,
                              fontSize: isTV || isLarge ? getFontSize(14) : 13,
                              paddingVertical: 6,
                            },
                          ]}
                          value={editingName}
                          onChangeText={setEditingName}
                          onSubmitEditing={() => confirmRename(group.id, index)}
                          returnKeyType="done"
                          disableFullscreenUI={true}
                          blurOnSubmit={true}
                          onFocus={() => setFocusTarget("edit-input")}
                        />
                        {isTV ? (
                          <>
                            <TVFocusable
                              testID={`save-rename-${group.id}`}
                              accessibilityLabel={`Save ${group.name}`}
                              isSpatialFocused={focusTarget === "edit-save"}
                              style={[styles.iconActionButton, { backgroundColor: colors.primary }]}
                              focusedStyle={{ borderColor: colors.text }}
                              onPress={() => confirmRename(group.id, index)}
                            >
                              <Check size={16} color={inverted} />
                            </TVFocusable>
                            <TVFocusable
                              testID={`cancel-rename-${group.id}`}
                              accessibilityLabel="Cancel rename"
                              isSpatialFocused={focusTarget === "edit-cancel"}
                              style={[
                                styles.iconActionButton,
                                { backgroundColor: colors.background || "#12131C" },
                              ]}
                              focusedStyle={{ borderColor: colors.primary }}
                              onPress={() => cancelRename(index)}
                            >
                              <X size={16} color={colors.textSecondary} />
                            </TVFocusable>
                          </>
                        ) : (
                          <>
                            <Pressable
                              testID={`save-rename-${group.id}`}
                              accessibilityLabel={`Save ${group.name}`}
                              style={[styles.iconActionButton, { backgroundColor: colors.primary }]}
                              onPress={() => confirmRename(group.id, index)}
                            >
                              <Check size={16} color={inverted} />
                            </Pressable>
                            <Pressable
                              testID={`cancel-rename-${group.id}`}
                              accessibilityLabel="Cancel rename"
                              style={[
                                styles.iconActionButton,
                                { backgroundColor: colors.background || "#12131C" },
                              ]}
                              onPress={() => cancelRename(index)}
                            >
                              <X size={16} color={colors.textSecondary} />
                            </Pressable>
                          </>
                        )}
                      </View>
                    );
                  }

                  if (isTV) {
                    return (
                      <View key={group.id} style={styles.groupRowContainer}>
                        <TVFocusable
                          isSpatialFocused={isRowFocused(index, "toggle")}
                          style={[
                            styles.groupRow,
                            {
                              flex: 1,
                              backgroundColor: inGroup
                                ? "rgba(255, 179, 56, 0.12)"
                                : colors.surface || colors.card,
                              borderColor: inGroup ? colors.primary : "transparent",
                            },
                          ]}
                          focusedStyle={{ borderColor: colors.primary }}
                          onPress={() => handleToggle(group.id)}
                        >
                          <View style={styles.groupRowLeft}>
                            {inGroup ? (
                              <CheckSquare size={20} color={colors.primary} />
                            ) : (
                              <Square size={20} color={colors.textSecondary} />
                            )}
                            <Text style={styles.groupEmoji}>{group.icon || "🐾"}</Text>
                            <Text
                              style={[
                                styles.groupName,
                                {
                                  color: colors.text,
                                  fontSize: getFontSize(16),
                                  fontWeight: inGroup ? "700" : "500",
                                },
                              ]}
                              numberOfLines={1}
                            >
                              {group.name}
                            </Text>
                          </View>
                          <Text style={[styles.groupCount, { color: colors.textSecondary }]}>
                            {group.channelIds.length}{" "}
                            {group.channelIds.length === 1 ? "channel" : "channels"}
                          </Text>
                        </TVFocusable>
                        <TVFocusable
                          testID={`rename-group-${group.id}`}
                          accessibilityLabel={`Rename ${group.name}`}
                          isSpatialFocused={isRowFocused(index, "rename")}
                          style={[
                            styles.iconActionButton,
                            { backgroundColor: colors.surface || colors.card },
                          ]}
                          focusedStyle={{ borderColor: colors.primary }}
                          onPress={() => startRename(group)}
                        >
                          <Pencil size={16} color={colors.textSecondary} />
                        </TVFocusable>
                        <TVFocusable
                          testID={`delete-group-${group.id}`}
                          accessibilityLabel={`Delete ${group.name}`}
                          isSpatialFocused={isRowFocused(index, "delete")}
                          style={[
                            styles.iconActionButton,
                            { backgroundColor: colors.surface || colors.card },
                          ]}
                          focusedStyle={{ borderColor: dangerColor }}
                          onPress={() => handleDeleteGroup(group.id, index)}
                        >
                          <Trash2 size={16} color={dangerColor} />
                        </TVFocusable>
                      </View>
                    );
                  }

                  return (
                    <View key={group.id} style={styles.groupRowContainer}>
                      <Pressable
                        style={({ pressed }) => [
                          styles.groupRow,
                          {
                            flex: 1,
                            backgroundColor: inGroup
                              ? "rgba(255, 179, 56, 0.12)"
                              : colors.surface || colors.card,
                            borderColor: inGroup ? colors.primary : "transparent",
                            opacity: pressed ? 0.8 : 1,
                          },
                        ]}
                        onPress={() => handleToggle(group.id)}
                      >
                        <View style={styles.groupRowLeft}>
                          {inGroup ? (
                            <CheckSquare size={18} color={colors.primary} />
                          ) : (
                            <Square size={18} color={colors.textSecondary} />
                          )}
                          <Text style={styles.groupEmoji}>{group.icon || "🐾"}</Text>
                          <Text
                            style={[
                              styles.groupName,
                              {
                                color: colors.text,
                                fontSize: isLarge ? 16 : 14,
                                fontWeight: inGroup ? "700" : "500",
                              },
                            ]}
                            numberOfLines={1}
                          >
                            {group.name}
                          </Text>
                        </View>
                        <Text style={[styles.groupCount, { color: colors.textSecondary }]}>
                          {group.channelIds.length}
                        </Text>
                      </Pressable>
                      <Pressable
                        testID={`rename-group-${group.id}`}
                        accessibilityLabel={`Rename ${group.name}`}
                        style={({ pressed }) => [
                          styles.iconActionButton,
                          {
                            backgroundColor: colors.surface || colors.card,
                            opacity: pressed ? 0.7 : 1,
                          },
                        ]}
                        onPress={() => startRename(group)}
                      >
                        <Pencil size={15} color={colors.textSecondary} />
                      </Pressable>
                      <Pressable
                        testID={`delete-group-${group.id}`}
                        accessibilityLabel={`Delete ${group.name}`}
                        style={({ pressed }) => [
                          styles.iconActionButton,
                          {
                            backgroundColor: colors.surface || colors.card,
                            opacity: pressed ? 0.7 : 1,
                          },
                        ]}
                        onPress={() => handleDeleteGroup(group.id, index)}
                      >
                        <Trash2 size={15} color={dangerColor} />
                      </Pressable>
                    </View>
                  );
                })
              )}
            </ScrollView>

            <View style={styles.footer}>
              {isTV ? (
                <TVFocusable
                  isSpatialFocused={focusTarget === "done"}
                  style={[styles.doneButton, { backgroundColor: colors.primary }]}
                  focusedStyle={{ borderColor: colors.text }}
                  onPress={handleClose}
                >
                  <Text
                    style={[
                      styles.doneButtonText,
                      { color: inverted, fontSize: getFontSize(16) },
                    ]}
                  >
                    Done
                  </Text>
                </TVFocusable>
              ) : (
                <Pressable
                  style={[styles.doneButton, { backgroundColor: colors.primary }]}
                  onPress={handleClose}
                >
                  <Text
                    style={[
                      styles.doneButtonText,
                      { color: inverted, fontSize: isLarge ? 16 : 14 },
                    ]}
                  >
                    Done
                  </Text>
                </Pressable>
              )}
            </View>
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </TVModalContainer>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
  },
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(18, 19, 28, 0.85)",
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  dialog: {
    width: "100%",
    maxWidth: 540,
    maxHeight: "88%",
    borderRadius: 20,
    borderWidth: 1.5,
    padding: 20,
  },
  header: {
    marginBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(255, 255, 255, 0.08)",
    paddingBottom: 10,
  },
  badge: {
    alignSelf: "flex-start",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    marginBottom: 6,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  title: {
    fontWeight: "700",
    marginBottom: 4,
  },
  subtitle: {
    fontSize: 13,
  },
  createContainer: {
    borderRadius: 14,
    padding: 10,
    marginBottom: 14,
  },
  inputRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  input: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  createButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 10,
  },
  createButtonText: {
    fontWeight: "700",
  },
  sectionTitle: {
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.8,
    marginBottom: 8,
  },
  groupList: {
    maxHeight: 240,
  },
  groupListContent: {
    gap: 8,
    paddingVertical: 4,
  },
  groupRowContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  editRow: {
    borderRadius: 12,
    padding: 8,
  },
  groupRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: 1.5,
  },
  iconActionButton: {
    padding: 10,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  groupRowLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flex: 1,
  },
  groupEmoji: {
    fontSize: 16,
  },
  groupName: {
    flex: 1,
  },
  groupCount: {
    fontSize: 12,
    fontWeight: "500",
    marginLeft: 8,
  },
  emptyState: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 20,
    paddingHorizontal: 16,
    gap: 8,
  },
  emptyEmoji: {
    fontSize: 28,
  },
  emptyText: {
    fontSize: 13,
    textAlign: "center",
    lineHeight: 18,
  },
  footer: {
    marginTop: 14,
    borderTopWidth: 1,
    borderTopColor: "rgba(255, 255, 255, 0.08)",
    paddingTop: 14,
  },
  doneButton: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 12,
    borderRadius: 12,
  },
  doneButtonText: {
    fontWeight: "700",
  },
});
