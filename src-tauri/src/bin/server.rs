use std::process::ExitCode;

#[cfg(feature = "web")]
#[tokio::main]
async fn main() -> ExitCode {
    if let Err(err) = gp_ladder_lib::server::run().await {
        eprintln!("连涨天梯服务退出: {err}");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

#[cfg(not(feature = "web"))]
fn main() -> ExitCode {
    eprintln!("gp-ladder-server 需要 --features web 编译");
    ExitCode::FAILURE
}
