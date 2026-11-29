import {preparePlanarGeometry,previewPlanarMachine} from '../services/planarImport2D/task.js';

self.onmessage=({data})=>{
  try {
    const {input,options}=data;
    if(data.preview) {
      self.postMessage({preview:previewPlanarMachine(input,options)});
      return;
    }
    const {input:source,...geometry}=preparePlanarGeometry(input,options);
    self.postMessage({geometry});
  } catch(error) {
    self.postMessage({error:error.message});
  }
};
