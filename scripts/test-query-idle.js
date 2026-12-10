const net = require("node:net");
const { Ts3QueryClient } = require("../src/ts3QueryClient");

const server = net.createServer((socket) => {
  socket.setEncoding("utf8");
  socket.write("TS3\nWelcome to the TeamSpeak 3 ServerQuery interface\n");

  let buffer = "";
  socket.on("error", () => null);
  socket.on("data", (chunk) => {
    buffer += chunk.replace(/\r/g, "");
    let index;
    while ((index = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;

      if (line.startsWith("serverinfo")) {
        socket.write("virtualserver_name=Idle\\sTest virtualserver_status=online\n");
      }
      socket.write("error id=0 msg=ok\n");
    }
  });
});

server.listen(0, "127.0.0.1", async () => {
  const { port } = server.address();
  const client = new Ts3QueryClient({
    host: "127.0.0.1",
    queryPort: port,
    serverPort: 9987,
    username: "serveradmin",
    password: "password",
    nickname: "IdleTest",
    timeoutMs: 3000
  });

  try {
    await client.connect();
    await wait(11000);
    const response = await client.command("serverinfo");
    if (response.records[0]?.virtualserver_name !== "Idle Test") {
      throw new Error("Unexpected serverinfo response after idle wait.");
    }
    client.disconnect();
    server.close();
    console.log("Query idle test passed.");
  } catch (error) {
    client.disconnect();
    server.close();
    console.error(error);
    process.exit(1);
  }
});

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
