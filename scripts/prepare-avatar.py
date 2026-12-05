"""
Prepare the Humano 3D character FBX asset into an optimized mobile-ready GLB
at assets/models/avatar.glb using Blender Python CLI.

Usage:
  flatpak run --filesystem=/run/media/congthang/Data:rw --filesystem=/home/congthang/Downloads:ro \
    org.blender.Blender --background --python scripts/prepare-avatar.py
"""

import json
import os
import zipfile
import bpy
import mathutils

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
ZIP_PATH = os.path.join(ROOT_DIR, "Humano_Rig-Plus_080-4620_FbxDae.zip")
DOWNLOADS_DIR = "/home/congthang/Downloads/Humano_Rig-Plus_080-4620_FbxDae"
CACHE_EXTRACT_DIR = os.path.join(ROOT_DIR, ".cache", "humano", "Humano_Rig-Plus_080-4620_FbxDae")
OUTPUT_GLB = os.path.join(ROOT_DIR, "assets", "models", "avatar.glb")
INSPECTION_JSON = os.path.join(ROOT_DIR, "assets", "models", "avatar-inspection.json")

ARKIT_52_BLENDSHAPES = [
    "browDownLeft",
    "browDownRight",
    "browInnerUp",
    "browOuterUpLeft",
    "browOuterUpRight",
    "cheekPuff",
    "cheekSquintLeft",
    "cheekSquintRight",
    "eyeBlinkLeft",
    "eyeBlinkRight",
    "eyeLookDownLeft",
    "eyeLookDownRight",
    "eyeLookInLeft",
    "eyeLookInRight",
    "eyeLookOutLeft",
    "eyeLookOutRight",
    "eyeLookUpLeft",
    "eyeLookUpRight",
    "eyeSquintLeft",
    "eyeSquintRight",
    "eyeWideLeft",
    "eyeWideRight",
    "jawForward",
    "jawLeft",
    "jawOpen",
    "jawRight",
    "mouthClose",
    "mouthDimpleLeft",
    "mouthDimpleRight",
    "mouthFrownLeft",
    "mouthFrownRight",
    "mouthFunnel",
    "mouthLeft",
    "mouthLowerDownLeft",
    "mouthLowerDownRight",
    "mouthPressLeft",
    "mouthPressRight",
    "mouthPucker",
    "mouthRight",
    "mouthRollLower",
    "mouthRollUpper",
    "mouthShrugLower",
    "mouthShrugUpper",
    "mouthSmileLeft",
    "mouthSmileRight",
    "mouthStretchLeft",
    "mouthStretchRight",
    "mouthUpperUpLeft",
    "mouthUpperUpRight",
    "noseSneerLeft",
    "noseSneerRight",
    "tongueOut",
]


def resolve_humano_dir() -> str:
    if os.path.isdir(DOWNLOADS_DIR):
        return DOWNLOADS_DIR
    if os.path.isdir(CACHE_EXTRACT_DIR):
        return CACHE_EXTRACT_DIR
    if os.path.isfile(ZIP_PATH):
        os.makedirs(os.path.dirname(CACHE_EXTRACT_DIR), exist_ok=True)
        print(f"Extracting {ZIP_PATH} to {os.path.dirname(CACHE_EXTRACT_DIR)} ...")
        with zipfile.ZipFile(ZIP_PATH, "r") as zf:
            zf.extractall(os.path.dirname(CACHE_EXTRACT_DIR))
        return CACHE_EXTRACT_DIR
    raise FileNotFoundError(f"Could not find Humano archive at {DOWNLOADS_DIR} or {ZIP_PATH}")


def compute_world_bounds(mesh_objs):
    min_x = min_y = min_z = float("inf")
    max_x = max_y = max_z = float("-inf")
    depsgraph = bpy.context.evaluated_depsgraph_get()
    for obj in mesh_objs:
        eval_obj = obj.evaluated_get(depsgraph)
        mesh = eval_obj.to_mesh()
        mat = obj.matrix_world
        for v in mesh.vertices:
            co = mat @ v.co
            min_x = min(min_x, co.x)
            min_y = min(min_y, co.y)
            min_z = min(min_z, co.z)
            max_x = max(max_x, co.x)
            max_y = max(max_y, co.y)
            max_z = max(max_z, co.z)
        eval_obj.to_mesh_clear()
    return (min_x, min_y, min_z), (max_x, max_y, max_z)


def optimize_materials_and_textures(mesh_objs):
    resized_images = []
    for obj in mesh_objs:
        for mat in obj.data.materials:
            if not mat or not mat.use_nodes:
                continue
            # Use alpha cutout (MASK) instead of HASHED/BLEND to avoid mobile sorting glitches & overdraw
            if hasattr(mat, "blend_method"):
                mat.blend_method = "CLIP"
            if hasattr(mat, "alpha_threshold"):
                mat.alpha_threshold = 0.5

            # Clean Specular IOR Level socket link and keep natural dielectric specular (0.4)
            nt = mat.node_tree
            for link in list(nt.links):
                if link.to_socket.name in ("Specular IOR Level", "Specular"):
                    nt.links.remove(link)
            for node in nt.nodes:
                if node.type == "BSDF_PRINCIPLED":
                    for sock_name in ("Specular IOR Level", "Specular"):
                        if sock_name in node.inputs:
                            node.inputs[sock_name].default_value = 0.4

            for node in nt.nodes:
                if node.type != "TEX_IMAGE" or not node.image:
                    continue
                img = node.image
                w, h = img.size[0], img.size[1]
                # Target <= 1024px on mobile for crisp look with small GLB payload
                target_max = 1024
                if "Hair" in img.name and ("Normal" in img.name or "Roughness" in img.name):
                    target_max = 512
                if w > target_max or h > target_max:
                    scale = target_max / max(w, h)
                    new_w = max(256, int(round(w * scale)))
                    new_h = max(256, int(round(h * scale)))
                    img.scale(new_w, new_h)
                    resized_images.append({
                        "image": img.name,
                        "from": [w, h],
                        "to": [new_w, new_h],
                    })
    return resized_images


def main():
    humano_dir = resolve_humano_dir()
    fbx_path = os.path.join(
        humano_dir,
        "Humano_Rig-Plus_080-4620_A-LOD2",
        "Humano_Rig-Plus_080-4620_01_A-LOD2.fbx",
    )
    if not os.path.isfile(fbx_path):
        raise FileNotFoundError(f"Expected FBX not found: {fbx_path}")

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.fbx(filepath=fbx_path)

    armatures = [o for o in bpy.data.objects if o.type == "ARMATURE"]
    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    if not armatures or not meshes:
        raise RuntimeError("Imported FBX is missing armature or mesh objects")

    arm_obj = armatures[0]
    mesh_obj = meshes[0]

    # Inspect shape keys against ARKit 52
    shape_keys = []
    if mesh_obj.data.shape_keys:
        shape_keys = [kb.name for kb in mesh_obj.data.shape_keys.key_blocks if kb.name != "Basis"]

    shape_key_set = set(shape_keys)
    present_arkit = [name for name in ARKIT_52_BLENDSHAPES if name in shape_key_set]
    missing_arkit = [name for name in ARKIT_52_BLENDSHAPES if name not in shape_key_set]
    extra_keys = [name for name in shape_keys if name not in set(ARKIT_52_BLENDSHAPES)]

    # Ground feet precisely at Z=0 (Y=0 in glTF Y-up)
    min_b, max_b = compute_world_bounds(meshes)
    z_offset = -min_b[2]
    center_x = (min_b[0] + max_b[0]) * 0.5
    center_y = (min_b[1] + max_b[1]) * 0.5

    arm_obj.location.x -= center_x
    arm_obj.location.y -= center_y
    arm_obj.location.z += z_offset
    bpy.context.view_layer.update()

    # Verify normalized bounds
    norm_min, norm_max = compute_world_bounds(meshes)

    # Optimize materials and textures for mobile WebGL
    resized = optimize_materials_and_textures(meshes)

    os.makedirs(os.path.dirname(OUTPUT_GLB), exist_ok=True)
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=OUTPUT_GLB,
        export_format="GLB",
        use_selection=False,
        export_yup=True,
        export_apply=False,
        export_animations=True,
        export_skins=True,
        export_morph=True,
        export_morph_normal=False,
        export_morph_tangent=False,
        export_materials="EXPORT",
        export_image_format="AUTO",
        export_jpeg_quality=85,
    )

    glb_size = os.path.getsize(OUTPUT_GLB)
    report = {
        "sourceFbx": os.path.relpath(fbx_path, humano_dir),
        "outputGlb": os.path.relpath(OUTPUT_GLB, ROOT_DIR),
        "glbSizeBytes": glb_size,
        "glbSizeMB": round(glb_size / (1024 * 1024), 2),
        "armatureName": arm_obj.name,
        "boneCount": len(arm_obj.data.bones),
        "bones": [b.name for b in arm_obj.data.bones],
        "meshName": mesh_obj.name,
        "vertexCount": len(mesh_obj.data.vertices),
        "polygonCount": len(mesh_obj.data.polygons),
        "vertexGroupCount": len(mesh_obj.vertex_groups),
        "embeddedActions": [a.name for a in bpy.data.actions],
        "arkit52Total": len(ARKIT_52_BLENDSHAPES),
        "arkitPresentCount": len(present_arkit),
        "arkitMissingCount": len(missing_arkit),
        "arkitPresent": present_arkit,
        "arkitMissing": missing_arkit,
        "extraShapeKeys": extra_keys,
        "boundsBeforeMeters": {
            "min": [round(v, 4) for v in min_b],
            "max": [round(v, 4) for v in max_b],
        },
        "boundsAfterBlenderMeters": {
            "min": [round(v, 4) for v in norm_min],
            "max": [round(v, 4) for v in norm_max],
            "height": round(norm_max[2] - norm_min[2], 4),
        },
        "resizedTextures": resized,
        "licenseUrl": "https://humano3d.com/terms-license-agreement/",
    }
    with open(INSPECTION_JSON, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2, ensure_ascii=False)

    print("Exported GLB:", OUTPUT_GLB, f"({report['glbSizeMB']} MB)")
    print("Bones:", report["boneCount"], "ARKit present:", report["arkitPresentCount"], "/ 52")
    print("Normalized height (m):", report["boundsAfterBlenderMeters"]["height"], "minZ:", report["boundsAfterBlenderMeters"]["min"][2])


if __name__ == "__main__":
    main()
