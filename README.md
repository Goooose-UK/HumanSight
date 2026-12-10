# HumanSight

HumanSight is a local-first visual review tool for detecting whether a camera scene contains people. Detection runs in the browser; live camera frames are not uploaded by the app.

## Live scanner

Start the camera to run the COCO-SSD person detector. Adjust the detection threshold to trade sensitivity for fewer low-confidence detections. The optional **LiDAR view** adds a stylized grid, scanlines, and sweeping glow over the preview and detections. It is a visual effect only: it does not measure depth and does not require or emulate LiDAR hardware.

The detector identifies the **person** class, not faces or identities. HumanSight does not perform face recognition, biometric matching, or determine who a person is. Use the tool only with appropriate permission and follow applicable privacy and data-protection requirements.

Camera access requires browser permission and HTTPS (or localhost). The TensorFlow.js and COCO-SSD libraries are loaded from jsDelivr, so an internet connection is required to fetch them unless they are already cached.

## Run locally

```sh
npm install
npm start
```

Then open `http://localhost:3000`. To package the desktop app, run `npm run make` on a supported platform.

## License

GNU General Public License v3.0
