package dev.sandkasten.mobile;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "LanHttp")
public class LanHttpPlugin extends Plugin {
    private final ExecutorService requests = Executors.newFixedThreadPool(4);

    @PluginMethod public void request(PluginCall call) {
        requests.execute(() -> {
            try {
                LanGateway gateway = LanGateway.parse(call.getString("address", ""));
                LanGateway.Response response = gateway.request(call.getString("method", ""),
                    call.getString("path", ""), call.getString("token", ""), call.getString("body"));
                JSObject result = new JSObject();
                result.put("status", response.status());
                result.put("data", response.data());
                call.resolve(result);
            } catch (IllegalArgumentException e) {
                call.reject("请检查局域网地址、端口和访问令牌");
            } catch (Exception e) {
                call.reject("无法访问局域网网关，请检查电脑服务和网络连接");
            }
        });
    }

    @Override protected void handleOnDestroy() {
        requests.shutdownNow();
        super.handleOnDestroy();
    }
}
