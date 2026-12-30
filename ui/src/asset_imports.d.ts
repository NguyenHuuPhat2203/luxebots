declare module "*?worker" {
  const BundledWorker: new () => Worker;
  export default BundledWorker;
}

declare module "*?url" {
  const assetUrl: string;
  export default assetUrl;
}
