import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { fitCameraToVisibleObjects } from "../src/services/visualization/geometryCameraFit.js";

function cameraControls(camera) {
  return {
    target: new THREE.Vector3(),
    update() {
      camera.lookAt(this.target);
      camera.updateMatrixWorld();
    },
  };
}

test("a single point stays centered with float32 view matrices in both projections", () => {
  for (const xyz of [[0, 0, 0], [5, 10, 15], [20, 40, 60], [1e6, -2e6, 3e6]]) {
    const point = new THREE.Vector3(...xyz);
    const layer = new THREE.Points(new THREE.BufferGeometry().setFromPoints([point]));
    for (const camera of [
      new THREE.OrthographicCamera(-1.5, 1.5, 1, -1),
      new THREE.PerspectiveCamera(45, 1.5),
    ]) {
      camera.up.set(0, 0, 1);
      camera.position.set(1, 1, 1);
      const controls = cameraControls(camera);
      for (const preserve of [false, true]) {
        const options = preserve ? { target: controls.target.clone() } : {};
        assert.ok(fitCameraToVisibleObjects(THREE, camera, controls, [layer], options));
        assert.ok(controls.target.distanceTo(point) < 1e-8);
        // WebGL uploads float32 uniforms. Projecting with doubles alone hides the bug.
        const view = new THREE.Matrix4().fromArray(camera.matrixWorldInverse.elements.map(Math.fround));
        const projection = new THREE.Matrix4().fromArray(camera.projectionMatrix.elements.map(Math.fround));
        const ndc = point.clone().applyMatrix4(view).applyMatrix4(projection);
        const errorPx = Math.hypot(ndc.x * 450, ndc.y * 300);
        assert.ok(errorPx < 0.5, `${camera.type} at ${xyz} shifted by ${errorPx} pixels`);
        assert.ok(ndc.z > -1 && ndc.z < 1, "point must not be clipped");
      }
    }
    layer.geometry.dispose();
    layer.material.dispose();
  }
});

test("a small nonzero segment retains tight framing and honors the requested padding", () => {
  const halfWidth = 0.0001;
  const layer = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(-halfWidth, 0, 0), new THREE.Vector3(halfWidth, 0, 0),
  ]));
  for (const camera of [
    new THREE.OrthographicCamera(-1, 1, 1, -1),
    new THREE.PerspectiveCamera(45, 1),
  ]) {
    const controls = cameraControls(camera);
    for (const padding of [undefined, 0.5, NaN, 1, 1.25]) {
      camera.position.set(0, 0, 1);
      assert.ok(fitCameraToVisibleObjects(THREE, camera, controls, [layer], { padding }));
      const rightEdge = new THREE.Vector3(halfWidth, 0, 0).project(camera).x;
      const expected = padding >= 1 ? padding : 1.08;
      assert.ok(Math.abs(rightEdge - 1 / expected) < 1e-6);
    }
  }
  layer.geometry.dispose();
  layer.material.dispose();
});

test("camera fitting uses a 1e-6 squared-length threshold for short view vectors and near-parallel up axes", () => {
  const geometry=new THREE.BufferGeometry().setAttribute("position",new THREE.Float32BufferAttribute([-1,-1,-1,1,1,1],3));
  const object=new THREE.Points(geometry,new THREE.PointsMaterial());
  for(const distance of [.0005,.002]) {
    const camera=new THREE.PerspectiveCamera(45,1,.01,1000);camera.position.set(0,0,distance);
    const controls={target:new THREE.Vector3(),update(){camera.lookAt(this.target);camera.updateMatrixWorld();}};
    assert.equal(fitCameraToVisibleObjects(THREE,camera,controls,[object]),true);
    const backward=camera.position.clone().sub(controls.target).normalize();
    const expected=distance<.001?new THREE.Vector3(1,1,1).normalize():new THREE.Vector3(0,0,1);
    assert.ok(backward.distanceTo(expected)<1e-10);
  }
  for(const angle of [.0005,.002]) {
    const camera=new THREE.OrthographicCamera(-2,2,1,-1,.01,1000);camera.position.set(0,0,10);camera.up.set(Math.sin(angle),0,Math.cos(angle));
    const controls={target:new THREE.Vector3(),update(){camera.lookAt(this.target);camera.updateMatrixWorld();}};
    const wide=geometry.clone();wide.getAttribute("position").setX(0,-3);wide.getAttribute("position").setX(1,3);
    const layer=new THREE.Points(wide,object.material);
    assert.equal(fitCameraToVisibleObjects(THREE,camera,controls,[layer]),true);
    assert.ok(Math.abs(camera.top-(angle<.001?1.62:3.24))<1e-10);wide.dispose();
  }
  geometry.dispose();object.material.dispose();
});
