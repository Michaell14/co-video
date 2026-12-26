/** The address of a script that the browser loads by itself, as Vite builds it from a file of its own. */
declare module '*?worker&url' {
  const url: string;
  export default url;
}
