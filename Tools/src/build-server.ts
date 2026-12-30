/** Every tool group on one McpServer. Importing this starts nothing. */

import { McpServer } from "@modelcontextprotocol/server";

import { packageVersion } from "./package-info.js";

import { registerServerTools } from "./tools/server.js";
import {
  registerCollectionTools,
  registerSceneTools,
  registerViewLayerTools,
} from "./tools/scene.js";
import { registerObjectTools } from "./tools/object.js";
import { registerMeshTools } from "./tools/mesh.js";
import { registerModifierTools } from "./tools/modifier.js";
import {
  registerMaterialTools,
  registerNodeGroupTools,
  registerShaderNodeTools,
} from "./tools/material.js";
import { registerUVTools } from "./tools/uv.js";
import { registerBakeTools } from "./tools/bake.js";
import {
  registerCompositorTools,
  registerGeoNodeTools,
} from "./tools/geo-node.js";
import {
  registerArmatureTools,
  registerBoneCollectionTools,
  registerBoneTools,
  registerConstraintTools,
  registerDriverTools,
  registerMetaHumanTools,
  registerShapeKeyTools,
  registerVertexGroupTools,
} from "./tools/rig.js";
import { registerAnimationTools } from "./tools/animation.js";
import {
  registerCollisionTools,
  registerSculptTools,
  registerSocketTools,
} from "./tools/sculpt-collision.js";
import {
  registerCameraTools,
  registerLightTools,
  registerRenderTools,
  registerWorldTools,
} from "./tools/lighting-render.js";
import {
  registerAssetTools,
  registerFileTools,
  registerLibraryTools,
} from "./tools/file.js";
import {
  registerExportAnimationTools,
  registerExportStaticTools,
  registerImportTools,
} from "./tools/export.js";
import { registerExecTools } from "./tools/exec.js";
import { registerVisionTools } from "./tools/vision.js";
import { registerPostprocTools } from "./tools/postproc.js";
import { registerParametricTools } from "./tools/parametric.js";
import { registerGenerateTools } from "./tools/generate.js";
import { registerUiTools } from "./tools/ui.js";

export function buildServer(): McpServer {
  const server = new McpServer({
    name: "blender-agent",
    version: packageVersion(),
  });

  registerServerTools(server);

  registerSceneTools(server);
  registerCollectionTools(server);
  registerViewLayerTools(server);
  registerObjectTools(server);
  registerCollisionTools(server);
  registerMaterialTools(server);
  registerUVTools(server);
  registerFileTools(server);
  registerExportStaticTools(server);

  registerModifierTools(server);
  registerMeshTools(server);
  registerArmatureTools(server);
  registerBoneTools(server);
  registerBoneCollectionTools(server);
  registerConstraintTools(server);
  registerDriverTools(server);
  registerVertexGroupTools(server);
  registerShapeKeyTools(server);
  registerAnimationTools(server);
  registerMetaHumanTools(server);
  registerSocketTools(server);
  registerSculptTools(server);

  registerBakeTools(server);
  registerShaderNodeTools(server);
  registerNodeGroupTools(server);
  registerGeoNodeTools(server);
  registerCompositorTools(server);

  registerLightTools(server);
  registerWorldTools(server);
  registerCameraTools(server);
  registerRenderTools(server);
  registerLibraryTools(server);
  registerAssetTools(server);
  registerExportAnimationTools(server);
  registerImportTools(server);

  registerExecTools(server);

  registerVisionTools(server);
  registerPostprocTools(server);
  registerParametricTools(server);
  registerGenerateTools(server);

  registerUiTools(server);

  return server;
}
