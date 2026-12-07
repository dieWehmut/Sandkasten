use prost::Message;

#[allow(dead_code)]
mod generated {
    // The generated prost module includes its companion Tonic file.
    include!("../src/pb/sandkasten.v1.rs");
}

#[test]
fn generated_job_request_round_trips() {
    let request = generated::GetJobRequest {
        job_id: "generated-contract-test".to_owned(),
    };
    let bytes = request.encode_to_vec();
    assert_eq!(
        generated::GetJobRequest::decode(bytes.as_slice()).unwrap(),
        request,
    );
}

#[tokio::test]
async fn generated_job_service_client_accepts_a_channel() {
    let channel = tonic::transport::Endpoint::from_static("http://127.0.0.1:50051").connect_lazy();
    let _client = generated::job_service_client::JobServiceClient::new(channel);
}
