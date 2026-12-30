---
name: modeling
description: How to model something good in Blender with the blender-agent tools, from references to export. Use for any request to build a prop, character, vehicle or environment.
---

# Modeling

Three habits separate an asset from a pile of cubes: decide the dimensions first, look at every step, and fix one thing at a time.

## 1. References and dimensions

Ask for a reference or search for one: front, side, and one that shows the style. Then write down, before the first call:

```yaml
target: beach chair
size_m: { length: 1.70, width: 0.60, height: 0.95 }
proportions: { recline_deg: 28, seat_height_m: 0.40, slats: 7 }
materials: { frame: worn teak, fabric: faded orange canvas }
budget: 8000 triangles
deliver: [blend, fbx]
```

`parametric_anatomy_human` and `parametric_anatomy_furniture` give typical proportions.

## 2. Choose how to build it

| Subject | Way |
|---|---|
| In the library (`parametric_list`) | `parametric_build`. Sizes are parameters |
| Hard-surface, made of clear parts | Primitives plus modifiers, one object per part |
| Organic or sculpted | Say that primitives will look rough. `generate_image_to_3d` works if the user set up a provider |

Name every part. Keep modifiers live until the shape is approved.

## 3. Look, then fix

1. `vision_snapshot` after each change. Look at the picture.
2. Compare it with the reference: outline, proportions, parts that float or overlap, materials, light.
3. Fix the worst problem only. Changing shape, material and light together hides what helped.
4. `vision_contact_sheet` before you call the shape done. One view hides mistakes.

With a reference photo from the same angle, `vision_silhouette_compare` measures how close the outline is. After about five rounds with no progress, change the approach or ask the user.

## 4. Finish

1. `object_apply_transform`. Unapplied scale distorts bevels and exports.
2. Clean up only if needed: `postproc_quad_remesh`, `postproc_decimate`, `postproc_lod_generate`.
3. `uv_smart_project`, then `uv_validate_for_baking` if you will bake.
4. `vision_topology_inspect` and `vision_scale_report`. Check triangles against the budget, open edges and real size.
5. Export. For Unreal, `export_fbx_static` has the right defaults.

## When it looks wrong

| You see | Try |
|---|---|
| A stack of boxes | Bevel the edges, vary thickness, go back to the reference |
| Washed-out colour | `render_set_view_transform` with Standard |
| Uneven bevels | Apply scale before the modifier |
| No change after a mesh edit | Compare vertex counts. Some edits report success with no effect |
| Holes or overlaps | `postproc_voxel_remesh` joins parts. It also removes fine detail |

Faces, hands and other sculpted detail are out of reach for these tools. Tell the user early.
