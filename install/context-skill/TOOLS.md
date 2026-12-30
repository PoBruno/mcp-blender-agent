# TOOLS — reference by domain

Every MCP tool the `blender-agent` server exposes, grouped by domain. <!-- count -->224 tools.<!-- /count --> The lists are generated from the code (`npm run digest`); the notes are written by hand.

Every tool returns the structured contract:
```ts
{ ok: boolean, data?, refs?, nextSteps?, warnings?, errorCode? }
```

`refs` are the IDs you chain to the next call.

---

## Server / lifecycle

<!-- tools: blender_* server_* addon_* batch -->
`blender_launch`, `blender_instances`, `blender_select`, `blender_config`, `blender_quit`, `server_status`, `server_handlers`, `server_shutdown`, `addon_restart`, `batch`.
<!-- /tools -->

Edits not showing up, or Blender not answering? `blender_instances` lists every running Blender, what each is busy with, and which one you are talking to.

`blender_quit` refuses to lose unsaved work (`UNSAVED_CHANGES`). Ask the user before `discardUnsaved`.

### Interface

`ui_get_state` (what the user sees, plus `gotchas`), `ui_set` (tool, workspace, mode, editor, panel, menu, view), `ui_find` (menu path, shortcut, setting), `ui_hint` (card on screen), `live_mode` (how visible edits are).

Use `blender_launch` once per session. `server_handlers` is your self-discovery tool — call it whenever you're unsure a capability exists.

---

## File I/O

<!-- tools: file_* image_* -->
`file_new`, `file_save`, `file_save_as`, `file_open`, `file_append_data`, `file_pack_all`, `file_unpack_all`, `image_save_as`.
<!-- /tools -->

---

## Scene / collection / view layer

<!-- tools: scene_* | collection_* | view_layer_* -->
`scene_create`, `scene_set_active`, `scene_set_unit_scale_for_modular_kit`, `scene_list`, `scene_set_frame_range`.

`collection_create`, `collection_move_objects`, `collection_list`, `collection_delete`, `collection_instance_create`.

`view_layer_create`, `view_layer_create_for_export`, `view_layer_list`.
<!-- /tools -->

---

## Object — base CRUD + transforms

<!-- tools: object_* -->
`object_create`, `object_apply_transform`, `object_set_mode`, `object_rename`, `object_add_blockout`, `object_set_transform`, `object_duplicate_linked`, `object_delete`, `object_list`, `object_get_info`, `object_add_constraint`, `object_list_constraints`, `object_remove_constraint`, `object_update_constraint`.
<!-- /tools -->

`object_set_mode` is mandatory before mesh-edit / sculpt / pose operations that require their mode. The composite tools handle this for you.

---

## Mesh editing

<!-- tools: mesh_* -->
`mesh_set_origin_to_snap_corner`, `mesh_parent_to_armature`, `mesh_extrude_region_move`, `mesh_bevel`, `mesh_loop_cut`, `mesh_subdivide`, `mesh_merge_by_distance`, `mesh_shade_smooth`, `mesh_shade_flat`, `mesh_recalc_normals`, `mesh_triangulate`, `mesh_join`, `mesh_separate_by_loose_parts`.
<!-- /tools -->

`bmesh`-backed. All run on the main thread inside Edit Mode, restore Object Mode on exit.

---

## Modifiers

<!-- tools: modifier_* -->
`modifier_add`, `modifier_set_property`, `modifier_apply`, `modifier_remove`, `modifier_list`, `modifier_reorder`.
<!-- /tools -->

Non-destructive. Prefer over `mesh_*` for any "make it smoother / mirror / array / lattice" intent.

---

## Material + shader graph

<!-- tools: material_* | shader_node_* | node_group_* -->
`material_create`, `material_set_principled`, `material_delete`, `material_assign_slot`, `material_slot_add`, `material_create_procedural_grid`, `material_create_pbr_from_textures`.

`shader_node_add`, `shader_node_set_input_value`, `shader_node_connect_pins`, `shader_node_remove`, `shader_node_list`.

`node_group_create`, `node_group_instance_in_material`.
<!-- /tools -->

For texture-driven PBR, `material_create_pbr_from_textures` builds the full graph in one call. For procedural, compose nodes manually.

---

## Geometry nodes

<!-- tools: geo_node_* -->
`geo_node_group_create`, `geo_node_add_node`, `geo_node_connect`, `geo_node_apply_to_object`, `geo_node_set_node_input`.
<!-- /tools -->

---

## UV

<!-- tools: uv_* -->
`uv_layer_create`, `uv_unwrap`, `uv_smart_project`, `uv_unwrap_smart_project`, `uv_pack_islands`, `uv_average_islands_scale`, `uv_mark_seams`, `uv_minimize_stretch`, `uv_validate_for_baking`.
<!-- /tools -->

---

## Armature / rigging

<!-- tools: armature_* -->
`armature_create`, `armature_create_biped`, `armature_show_in_front`, `armature_set_pose_position`, `armature_add_ue5_ik_bones`, `armature_validate_ue5_convention`, `armature_rename_to_ue5_convention`, `armature_parent_with_auto_weights`, `armature_pose_mirror`, `armature_pose_snapshot`, `armature_pose_apply`, `armature_pose_library_list`.
<!-- /tools -->

### Bones

<!-- tools: bone_* -->
`bone_add`, `bone_set_parent`, `bone_rename`, `bone_set_pose_transform`, `bone_delete`, `bone_delete_by_pattern`, `bone_list`, `bone_set_edit_transform`, `bone_set_roll`, `bone_recalculate_roll`, `bone_collection_create`, `bone_collection_assign_bone`, `bone_add_constraint`, `bone_list_constraints`, `bone_remove_constraint`, `bone_update_constraint`, `bone_set_custom_shape`, `bone_ik_setup`.
<!-- /tools -->

### Vertex groups

<!-- tools: vertex_group_* -->
`vertex_group_create`, `vertex_group_assign_vertices`, `vertex_group_delete`.
<!-- /tools -->

---

## Animation

<!-- tools: action_* | keyframe_* pose_* | fcurve_* | nla_* | anim_* driver_* -->
`action_create`, `action_mirror`, `action_assign_to_object`, `action_unassign_from_object`, `action_list`, `action_inspect`, `action_rename`, `action_duplicate`.

`keyframe_add`, `keyframe_bone_pose`, `keyframe_set_interpolation`, `pose_set`.

`fcurve_list`, `fcurve_evaluate`, `fcurve_add_modifier`.

`nla_push_action_to_strip`, `nla_track_add`, `nla_list`, `nla_strip_remove`, `nla_strip_update`.

`anim_bake_action`, `driver_add`, `driver_remove`.
<!-- /tools -->

Always set `useFakeUser: true` when creating an Action you'll later push to NLA — otherwise it can be garbage-collected.

### Aim Offset (UE5 9-pose matrix)

<!-- tools: aim_offset_* -->
`aim_offset_bake_9_pose_matrix`, `aim_offset_validate_9_pose_matrix`, `aim_offset_split_to_9_single_frame_actions`.
<!-- /tools -->

---

## Shape keys + MetaHuman

<!-- tools: shape_key_* | metahuman_* -->
`shape_key_add`, `shape_key_set_value`, `shape_key_rename`.

`metahuman_arkit52_list`, `metahuman_ensure_arkit52_shape_keys`.
<!-- /tools -->

---

## Sculpting + collision + sockets

<!-- tools: sculpt_* | collision_* | socket_* -->
`sculpt_enable_dyntopo`, `sculpt_voxel_remesh`.

`collision_add_box`, `collision_add_convex_hull`.

`socket_add`.
<!-- /tools -->

---

## Post-processing

<!-- tools: postproc_* -->
`postproc_voxel_remesh`, `postproc_quad_remesh`, `postproc_smart_uv_project`, `postproc_decimate`, `postproc_lod_generate`, `postproc_auto_smooth_normals`.
<!-- /tools -->

---

## Constraints (object-level)

`object_add_constraint`, `object_update_constraint`, `object_remove_constraint`, `object_list_constraints`. Bone-level constraints are under the Bones section above.

---

## Cameras + lights + world

<!-- tools: camera_* | light_* | world_* -->
`camera_create`, `camera_set_active`, `camera_set_dof`, `camera_set_clipping`, `camera_frame_object`.

`light_create`, `light_set_property`.

`world_create`, `world_assign_to_scene`.
<!-- /tools -->

---

## Render + compositor + bake

<!-- tools: render_* | compositor_* | bake_* -->
`render_set_engine`, `render_set_view_transform`, `render_set_resolution`, `render_render_still`, `render_render_animation`, `render_set_output`.

`compositor_enable`, `compositor_add_node`, `compositor_connect`, `compositor_set_node_property`, `compositor_set_node_input`.

`bake_setup_target_image`, `bake_run`.
<!-- /tools -->

---

## Import + export

### Import
<!-- tools: import_* -->
`import_fbx`, `import_obj`, `import_gltf`.
<!-- /tools -->

### Export
`export_fbx_static` — static mesh + collision.
`export_fbx_skeletal` — rig + mesh.
`export_fbx_animation` — action(s) on a rig.
`export_fbx_collection_batch` — one .fbx per object in a collection.
`export_gltf` — glTF / GLB.

Every export tool's parameters mirror Blender's operator panel 1:1, with tooltips quoted in `.describe()`.

---

## Parametric library

<!-- tools: parametric_* -->
`parametric_list`, `parametric_build`, `parametric_anatomy_human`, `parametric_anatomy_furniture`, `parametric_animation_timing`, `parametric_material_recipe`.
<!-- /tools -->

Builders shipped at v1.0: `chair_beach`, `table_dining`, `stool_bar`, `human_basic`. Use `parametric_list` to discover what else has been added.

---

## Asset library + linked data

<!-- tools: asset_* | library_* -->
`asset_mark`, `asset_clear`.

`library_link`, `library_make_override`, `library_reload`.
<!-- /tools -->

---

## Generative (image-to-3D)

`generate_image_to_3d` — wraps a configurable external generator (provider chosen at addon-load via env). Returns an imported mesh, slotted into the scene like any other object.

---

## Vision (the agent's eyes)

`vision_snapshot` — single render from an angle.
`vision_contact_sheet` — 6-angle grid for review.
`vision_turntable` — N-frame rotation render (sprite strip).
`vision_silhouette_compare` — IoU + diff heatmap against a reference image.
`vision_render_action` — sprite strip of an action over a frame range.
`vision_topology_inspect` — vertex/edge/face stats + non-manifold edges.
`vision_scale_report` — bounding box vs unit scale (catches the 100x scale bug).
`vision_screenshot_viewport` — raw viewport grab when you need WYSIWYG instead of a fresh render.

Use these aggressively. The agent has no eyes otherwise.

---

## Escape hatch

`exec_python` — arbitrary Python in Blender. **Disabled by default.** Enable by launching Blender with `BLENDER_AGENT_ALLOW_EXEC_PYTHON=1`. Treat as last resort; every "do X with Python" temptation should first be checked against `server_handlers` for an existing typed tool.

`exec_status` — reports whether `exec_python` is enabled and why.
